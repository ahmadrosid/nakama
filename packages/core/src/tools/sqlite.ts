import { Database } from "bun:sqlite";
import { dirname, join } from "node:path";
import { z } from "zod";
import type {
  ToolContext,
  ToolDefinition,
  WorkflowSqliteInspectResponse,
  WorkflowSqlitePreview,
  WorkflowSqliteTableInfo,
} from "../contract";
import { ensureDir, pathExists } from "../fs";
import { assertConfigPathSegment } from "../soul/resolve";
import { getUserConfigDir } from "../user-config";
import {
  jsonSchemaFromZod,
  parseToolInput,
  requiredTrimmedString,
} from "./schema";

export const sqliteInputSchema = z
  .object({
    params: z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])),
    sql: requiredTrimmedString("sql"),
  })
  .partial({ params: true })
  .strict();

type SqliteInput = z.infer<typeof sqliteInputSchema>;

type SqliteValue = string | number | bigint | boolean | null | Uint8Array;

type SqliteRow = Record<string, SqliteValue>;

const SqliteRowSchema = z.record(
  z.string(),
  z.union([
    z.string(),
    z.number().finite(),
    z.bigint(),
    z.boolean(),
    z.null(),
    z.instanceof(Uint8Array),
  ])
);

const JsonValueSchema = z.json();

function toJsonSqliteValue(
  value: SqliteValue
): z.infer<typeof JsonValueSchema> {
  const integer = z.bigint().safeParse(value);

  if (integer.success) {
    return integer.data.toString();
  }

  const bytes = z.instanceof(Uint8Array).safeParse(value);

  if (bytes.success) {
    return Array.from(bytes.data);
  }

  return JsonValueSchema.parse(value);
}

interface SqliteRowsResult {
  columns: string[];
  rows: SqliteRow[];
  /** More rows matched than the row or size limit lets through. */
  truncated?: boolean;
}

/** One tool call must not be able to pull a whole table into server memory. */
const MAX_RESULT_ROWS = 1000;

const MAX_RESULT_CHARS = 1_000_000;

interface SqliteRunResult {
  changes: number;
  lastInsertRowid: number;
}

export type SqliteToolOutput = SqliteRowsResult | SqliteRunResult;

export function getOrgWorkflowSqlitePath(orgId: string): string {
  return join(
    getUserConfigDir(),
    "orgs",
    assertConfigPathSegment(orgId, "orgId"),
    "workflow-data.sqlite"
  );
}

export const sqliteTool: ToolDefinition = {
  description:
    "Run one SQL statement against this organization's workflow SQLite file. Not the product database. Use params for bound values.",
  name: "sqlite",
  parameters: jsonSchemaFromZod(sqliteInputSchema),
  run: runSqliteTool,
};

export async function runSqliteTool(
  input: SqliteInput,
  context: ToolContext,
  options: { databasePath?: string } = {}
): Promise<SqliteToolOutput> {
  const parsed = parseToolInput(sqliteInputSchema, input);
  const sql = assertSafeSql(parsed.sql);
  const params = parsed.params ?? [];
  let databasePath = options.databasePath;

  if (!databasePath) {
    const orgId = context.orgId?.trim();

    if (!orgId) {
      throw new Error("orgId is required.");
    }

    databasePath = getOrgWorkflowSqlitePath(orgId);
  }

  if (databasePath !== ":memory:") {
    await ensureDir(dirname(databasePath));
  }

  const db = new Database(databasePath);

  try {
    if (databasePath !== ":memory:") {
      db.exec("PRAGMA synchronous = EXTRA");
    }

    const statement = db.query(sql);

    if (statement.columnNames.length > 0) {
      const rows: SqliteRow[] = [];
      let chars = 0;

      for (const row of statement.iterate(...params)) {
        // SAFETY: SQLite query rows contain only SQLite cell values under this statement API.
        const cells = row as SqliteRow;
        chars += JSON.stringify(cells, (_key, value) => {
          const integer = z.bigint().safeParse(value);

          return integer.success ? integer.data.toString() : value;
        }).length;

        if (rows.length >= MAX_RESULT_ROWS || chars > MAX_RESULT_CHARS) {
          return { columns: statement.columnNames, rows, truncated: true };
        }

        rows.push(cells);
      }

      return { columns: statement.columnNames, rows };
    }

    const result =
      params.length > 0 ? statement.run(...params) : statement.run();

    return {
      changes: result.changes,
      lastInsertRowid: Number(result.lastInsertRowid),
    };
  } finally {
    db.close();
  }
}

function assertSafeSql(sql: string): string {
  const body = sql.trim();

  const commands = body
    .replace(
      /'(?:''|[^'])*(?:'|$)|"(?:""|[^"])*(?:"|$)|`(?:``|[^`])*(?:`|$)|\[[^\]]*(?:\]|$)|--[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)/g,
      " "
    )
    .trim()
    .replace(/;$/, "");

  if (/\bATTACH\b/i.test(commands)) {
    throw new Error("ATTACH is not allowed.");
  }

  if (commands.includes(";")) {
    throw new Error("Only one SQL statement is allowed.");
  }

  return body;
}

const WORKFLOW_SQLITE_TABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

const WORKFLOW_SQLITE_PREVIEW_LIMIT = 50;

export async function inspectWorkflowSqlite(
  orgId: string,
  options: { databasePath?: string; limit?: number; table?: string } = {}
): Promise<WorkflowSqliteInspectResponse> {
  const databasePath = options.databasePath ?? getOrgWorkflowSqlitePath(orgId);

  if (databasePath !== ":memory:" && !(await pathExists(databasePath))) {
    if (options.table) {
      throw new Error("Table not found.");
    }

    return { preview: null, tables: [] };
  }

  const db =
    databasePath === ":memory:"
      ? new Database(databasePath)
      : new Database(databasePath, { readonly: true });

  try {
    const tables = listWorkflowSqliteTables(db);
    const requested = options.table?.trim();

    if (!requested) {
      return { preview: null, tables };
    }

    if (!tables.some((entry) => entry.name === requested)) {
      throw new Error("Table not found.");
    }

    return {
      preview: previewWorkflowSqliteTable(db, requested, options.limit),
      tables,
    };
  } finally {
    db.close();
  }
}

function listWorkflowSqliteTables(db: Database): WorkflowSqliteTableInfo[] {
  // SAFETY: This query selects only the `name` column from sqlite_master.
  const names = db
    .query(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    )
    .all() as Array<{ name: string }>;

  return names.map((entry) => ({
    name: entry.name,
    rowCount: Number(
      // SAFETY: COUNT(*) AS count returns one numeric `count` column.
      (
        db
          .query(
            `SELECT COUNT(*) AS count FROM ${quoteSqliteIdent(entry.name)}`
          )
          .get() as {
          count: number;
        }
      ).count
    ),
  }));
}

function previewWorkflowSqliteTable(
  db: Database,
  table: string,
  limit = WORKFLOW_SQLITE_PREVIEW_LIMIT
): WorkflowSqlitePreview {
  const ident = quoteSqliteIdent(table);

  // SAFETY: COUNT(*) AS count returns one numeric `count` column.
  const total = Number(
    (
      db.query(`SELECT COUNT(*) AS count FROM ${ident}`).get() as {
        count: number;
      }
    ).count
  );

  const capped = Math.min(
    Math.max(1, Math.trunc(limit)),
    WORKFLOW_SQLITE_PREVIEW_LIMIT
  );

  const statement = db.query(`SELECT * FROM ${ident} LIMIT ${capped}`);

  return {
    columns: statement.columnNames,
    rows: statement.all().map((row) => {
      const parsed = SqliteRowSchema.parse(row);

      return Object.fromEntries(
        Object.entries(parsed).map(([key, value]) => [
          key,
          toJsonSqliteValue(value),
        ])
      );
    }),
    table,
    total,
  };
}

function quoteSqliteIdent(name: string): string {
  if (!WORKFLOW_SQLITE_TABLE_NAME.test(name)) {
    throw new Error("Table not found.");
  }

  return `"${name}"`;
}
