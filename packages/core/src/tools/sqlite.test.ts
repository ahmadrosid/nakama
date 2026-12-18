import { afterEach, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  getOrgWorkflowSqlitePath,
  inspectWorkflowSqlite,
  runSqliteTool,
} from "./sqlite";

const previousConfigDir = process.env.NAKAMA_CONFIG_DIR;

afterEach(() => {
  if (previousConfigDir === undefined) {
    delete process.env.NAKAMA_CONFIG_DIR;
  } else {
    process.env.NAKAMA_CONFIG_DIR = previousConfigDir;
  }
});

describe("sqlite tool", () => {
  test("stops at the row limit instead of reading every row", async () => {
    const result = await runSqliteTool(
      {
        sql: "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3000000) SELECT i FROM n",
      },
      { orgId: "org_test" },
      { databasePath: ":memory:" }
    );

    expect(result).toMatchObject({ truncated: true });
    expect("rows" in result && result.rows).toHaveLength(1000);
  });

  test("stops at the size limit when rows are large", async () => {
    const result = await runSqliteTool(
      {
        sql: "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100) SELECT i, replace(hex(zeroblob(50000)), '0', 'x') AS big FROM n",
      },
      { orgId: "org_test" },
      { databasePath: ":memory:" }
    );

    expect(result).toMatchObject({ truncated: true });
    expect("rows" in result && result.rows.length).toBeLessThan(11);
  });

  test("returns columns and rows for SELECT", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nakama-sqlite-"));
    const databasePath = join(dir, "workflow-data.sqlite");

    try {
      expect(
        await runSqliteTool(
          { sql: "PRAGMA synchronous" },
          { orgId: "org_test" },
          { databasePath }
        )
      ).toEqual({ columns: ["synchronous"], rows: [{ synchronous: 3 }] });
      await runSqliteTool(
        { sql: "CREATE TABLE items (name TEXT)" },
        { orgId: "org_test" },
        { databasePath }
      );
      await runSqliteTool(
        { params: ["alpha"], sql: "INSERT INTO items (name) VALUES (?)" },
        { orgId: "org_test" },
        { databasePath }
      );

      const selected = await runSqliteTool(
        { sql: "SELECT name FROM items" },
        { orgId: "org_test" },
        { databasePath }
      );

      expect(selected).toEqual({
        columns: ["name"],
        rows: [{ name: "alpha" }],
      });
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  test.each(["-- report\n", "/* report */ "])(
    "returns query rows after a SQL comment %s",
    async (comment) => {
      const result = await runSqliteTool(
        { params: [42], sql: comment + "SELECT ? AS answer" },
        { orgId: "org_test" },
        { databasePath: ":memory:" }
      );

      expect(result).toEqual({
        columns: ["answer"],
        rows: [{ answer: 42 }],
      });
    }
  );

  test("returns inserted rows and saves the write with RETURNING", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nakama-sqlite-returning-"));
    const databasePath = join(dir, "workflow-data.sqlite");

    try {
      await runSqliteTool(
        { sql: "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT)" },
        { orgId: "org_test" },
        { databasePath }
      );

      const inserted = await runSqliteTool(
        {
          params: ["alpha"],
          sql: "INSERT INTO items (name) VALUES (?) RETURNING id, name",
        },
        { orgId: "org_test" },
        { databasePath }
      );

      expect(inserted).toEqual({
        columns: ["id", "name"],
        rows: [{ id: 1, name: "alpha" }],
      });
      expect(
        await runSqliteTool(
          { sql: "SELECT id, name FROM items" },
          { orgId: "org_test" },
          { databasePath }
        )
      ).toEqual(inserted);
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  test.each([
    "SELECT 'a;b' AS value",
    "SELECT 'attach' AS value",
    "SELECT 'it''s; attach' AS value",
    'SELECT 42 AS "attach;value"',
    "SELECT 42 AS [attach;value]",
    "SELECT 42 AS `attach;value`",
    "-- ATTACH; ignored\nSELECT 42 AS value",
    "/* ATTACH; ignored */ SELECT 42 AS value; -- trailing ;",
  ])("accepts SQL with quoted text and comments: %s", async (sql) => {
    const result = await runSqliteTool(
      { sql },
      {},
      { databasePath: ":memory:" }
    );

    expect("rows" in result && result.rows).toHaveLength(1);
  });

  test.each([
    "SELECT 'safe'; SELECT 2",
    "SELECT 1; -- comment\nSELECT 2",
    "/* comment */ ATTACH DATABASE ':memory:' AS other",
    "ATTACH /* comment */ DATABASE ':memory:' AS other",
    "SELECT 'safe'; ATTACH DATABASE ':memory:' AS other",
  ])(
    "rejects prohibited SQL after quoted text and comments: %s",
    async (sql) => {
      await expect(
        runSqliteTool({ sql }, {}, { databasePath: ":memory:" })
      ).rejects.toThrow();
    }
  );

  test("checks SQL with many unclosed brackets quickly", async () => {
    const started = performance.now();

    await expect(
      runSqliteTool(
        { sql: `SELECT 1 ${"[".repeat(200_000)}` },
        {},
        { databasePath: ":memory:" }
      )
    ).rejects.toThrow();

    expect(performance.now() - started).toBeLessThan(1000);
  });

  test("rejects a second statement before an unclosed quote", async () => {
    await expect(
      runSqliteTool(
        { sql: "SELECT 1; ATTACH DATABASE ':memory:' AS other [" },
        {},
        { databasePath: ":memory:" }
      )
    ).rejects.toThrow("ATTACH");
  });

  test("rejects ATTACH and multiple statements", async () => {
    await expect(
      runSqliteTool(
        { sql: "ATTACH DATABASE '/tmp/other.sqlite' AS other" },
        { orgId: "org_test" },
        { databasePath: ":memory:" }
      )
    ).rejects.toThrow("ATTACH");

    await expect(
      runSqliteTool(
        { sql: "SELECT 1; SELECT 2" },
        { orgId: "org_test" },
        { databasePath: ":memory:" }
      )
    ).rejects.toThrow("one SQL statement");
  });

  test("requires orgId when no override path is given", async () => {
    await expect(runSqliteTool({ sql: "SELECT 1" }, {})).rejects.toThrow(
      "orgId"
    );
  });

  test("inspects tables and preview rows", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nakama-sqlite-inspect-"));
    const databasePath = join(dir, "workflow-data.sqlite");

    try {
      await runSqliteTool(
        { sql: "CREATE TABLE items (name TEXT)" },
        { orgId: "org_test" },
        { databasePath }
      );
      await runSqliteTool(
        { params: ["alpha"], sql: "INSERT INTO items (name) VALUES (?)" },
        { orgId: "org_test" },
        { databasePath }
      );
      const listed = await inspectWorkflowSqlite("org_test", { databasePath });
      expect(listed).toEqual({
        preview: null,
        tables: [{ name: "items", rowCount: 1 }],
      });

      const previewed = await inspectWorkflowSqlite("org_test", {
        databasePath,
        table: "items",
      });

      expect(previewed.preview).toEqual({
        columns: ["name"],
        rows: [{ name: "alpha" }],
        table: "items",
        total: 1,
      });
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  test("inspects a missing file as empty and rejects unknown tables", async () => {
    const dir = await mkdtemp(join(tmpdir(), "nakama-sqlite-missing-"));
    const databasePath = join(dir, "workflow-data.sqlite");

    try {
      await expect(
        inspectWorkflowSqlite("org_test", { databasePath })
      ).resolves.toEqual({
        preview: null,
        tables: [],
      });
      await expect(
        inspectWorkflowSqlite("org_test", { databasePath, table: "items" })
      ).rejects.toThrow("Table not found");
      await runSqliteTool(
        { sql: "CREATE TABLE items (name TEXT)" },
        { orgId: "org_test" },
        { databasePath }
      );
      await expect(
        inspectWorkflowSqlite("org_test", {
          databasePath,
          table: "items; DROP TABLE items",
        })
      ).rejects.toThrow("Table not found");
    } finally {
      await rm(dir, { force: true, recursive: true });
    }
  });

  test("resolves a per-org file under the config dir", async () => {
    process.env.NAKAMA_CONFIG_DIR = "/tmp/nakama-config-test";
    expect(getOrgWorkflowSqlitePath("org_abc")).toBe(
      join("/tmp/nakama-config-test", "orgs", "org_abc", "workflow-data.sqlite")
    );
  });
});
