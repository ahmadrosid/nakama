import { Database, type SQLQueryBindings } from "bun:sqlite";
import { expect, test } from "bun:test";
import { createSqliteDatabaseAdapter } from "./adapters/sqlite";
import { migrateDatabase } from "./migrate";

// These tests read the table list from the database, so a new table is covered
// with no new test. When one fails for a new table, handle the table in the
// migration, move or delete that the test names.

const NOW = "2026-01-02T03:04:05.000Z";

type Column = {
  dflt_value: string | null;
  name: string;
  notnull: number;
  pk: number;
  type: string;
};

type Row = Record<string, SQLQueryBindings>;

const tablesOf = (db: Database) =>
  db
    .query<{ name: string }, []>(
      "SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
    )
    .all()
    .map(({ name }) => name);

const columnsOf = (db: Database, table: string) =>
  db.query<Column, []>(`PRAGMA table_info("${table}")`).all();

const rowsOf = (db: Database, table: string) =>
  db.query<Row, []>(`SELECT * FROM "${table}"`).all();

/** A value a real row could hold, for one of the two orgs, "a" and "b". */
function valueFor(table: string, column: Column, org: string) {
  // A chat of an app user, and an org with a parent, follow other rules.
  // A shared toolkit has not held a login since logins became personal.
  if (
    column.name === "app_user_id" ||
    `${table}.${column.name}` === "organizations.parent_org_id" ||
    (table === "composio_toolkits" &&
      column.dflt_value === null &&
      !column.notnull)
  ) {
    return null;
  }

  const owner =
    /^(?:parent_)?(organization|org|profile|session|user|automation|workflow|skill|tool|case|server)_id$/.exec(
      column.name
    )?.[1];

  if (owner) {
    return `${owner === "organization" ? "org" : owner}_${org}`;
  }

  if (column.name === "is_default") {
    return 1;
  }

  if (column.name === "status") {
    return table === "composio_toolkits" ? "enabled" : "failed";
  }

  if (column.pk > 0 && /INT/i.test(column.type)) {
    return org === "a" ? 1 : 2;
  }

  if (column.name === "id") {
    const names = new Map([
      ["organizations", "org"],
      ["regression_cases", "case"],
      ["mcp_servers", "server"],
    ]);

    return `${names.get(table) ?? table.replace(/s$/, "")}_${org}`;
  }

  if (/_at$|^date$|_date$/.test(column.name)) {
    return column.name === "archived_at" || column.name === "disabled_at"
      ? null
      : NOW;
  }

  // A default is a value the schema itself says is right.
  if (column.dflt_value !== null) {
    return;
  }

  if (/INT|REAL/i.test(column.type)) {
    return column.notnull ? 1 : null;
  }

  return `${column.name}_${org}`;
}

/** A migrated database with one row per org in every table. */
function filledDatabase(): Database {
  const db = new Database(":memory:");

  migrateDatabase(db);
  db.exec("PRAGMA foreign_keys = OFF; PRAGMA ignore_check_constraints = ON;");

  for (const table of tablesOf(db)) {
    // The migrations' own bookkeeping is right as it stands.
    if (table === "schema_version" || table === "applied_data_migrations") {
      continue;
    }

    db.exec(`DELETE FROM "${table}"`);

    for (const org of ["a", "b"]) {
      const names: string[] = [];
      const values: SQLQueryBindings[] = [];

      for (const column of columnsOf(db, table)) {
        const value = valueFor(table, column, org);

        if (value !== undefined) {
          names.push(`"${column.name}"`);
          values.push(value);
        }
      }

      db.query(
        `INSERT INTO "${table}" (${names.join()}) VALUES (${names.map(() => "?").join()})`
      ).run(...values);
    }
  }

  db.exec("PRAGMA foreign_keys = ON; PRAGMA ignore_check_constraints = OFF;");

  return db;
}

/** Tables that still hold `value` in one of `columns`. */
function tablesWith(db: Database, value: string, columns: RegExp): string[] {
  return tablesOf(db).filter((table) =>
    rowsOf(db, table).some((row) =>
      Object.entries(row).some(
        ([name, cell]) => cell === value && columns.test(name)
      )
    )
  );
}

test("opening a database again leaves every row as it was", () => {
  const db = filledDatabase();

  // A user picked an agent other than the first, seeded one as the default.
  const agents = columnsOf(db, "profiles")
    .map(({ name }) => {
      if (name === "id") {
        return "'default'";
      }

      return name === "is_default" ? "0" : `"${name}"`;
    })
    .join();

  db.exec(
    `INSERT INTO profiles SELECT ${agents} FROM profiles WHERE id = 'profile_a'`
  );

  const before = tablesOf(db).map((table) => [table, rowsOf(db, table)]);

  migrateDatabase(db);

  const after = tablesOf(db).map((table) => [table, rowsOf(db, table)]);

  expect(after).toEqual(before);
});

test("a unique index covers no column that can be NULL", () => {
  const db = filledDatabase();
  const gaps: string[] = [];

  for (const table of tablesOf(db)) {
    const nullable = new Set(
      columnsOf(db, table)
        .filter(({ notnull, pk }) => !(notnull || pk))
        .map(({ name }) => name)
    );

    for (const index of db
      .query<{ name: string; partial: number; unique: number }, []>(
        `PRAGMA index_list("${table}")`
      )
      .all()) {
      const columns = db
        .query<{ name: string | null }, []>(
          `PRAGMA index_info("${index.name}")`
        )
        .all();

      if (
        index.unique &&
        !index.partial &&
        columns.some(({ name }) => name && nullable.has(name))
      ) {
        gaps.push(index.name);
      }
    }
  }

  // SQLite lets rows with NULL in the key repeat. The three org indexes have a
  // partial index beside them for rows with no org, and events from before the
  // hash chain have no `seq`.
  expect(gaps.sort()).toEqual([
    "audit_events_seq",
    "mcp_servers_org_name_unique",
    "skills_org_source_path_unique",
    "tools_org_name_unique",
  ]);
});

test("deleting a chat removes its rows from every table", async () => {
  const db = filledDatabase();

  await createSqliteDatabaseAdapter(db).deleteSession("session_a");

  // The audit log is permanent, and proposals wait for an admin after the chat.
  expect(tablesWith(db, "session_a", /^(id|session_id)$/)).toEqual([
    "audit_events",
    "org_memory_proposals",
    "skill_proposals",
    "skill_suggestions",
  ]);
});

test("deleting an organization removes its rows from every table", async () => {
  const db = filledDatabase();

  db.exec("UPDATE organizations SET archived_at = created_at");
  await createSqliteDatabaseAdapter(db).deleteOrganization("org_a");

  expect(
    tablesWith(db, "org_a", /^(id|(parent_)?org_id|organization_id)$/)
  ).toEqual(["audit_events"]);
});

test("moving an agent leaves none of its rows in the old organization", async () => {
  const db = filledDatabase();

  db.exec("UPDATE profiles SET is_default = 0");
  await createSqliteDatabaseAdapter(db).moveProfile(
    "profile_a",
    "org_a",
    "org_b",
    "/org_a/profile_a",
    "/org_b/profile_a"
  );

  const left = tablesOf(db).filter((table) =>
    rowsOf(db, table).some(
      (row) => row.profile_id === "profile_a" && row.org_id === "org_a"
    )
  );

  // Shares are revoked, usage stays with the org that paid, the memory is the
  // org's own, and steps are read through their session's org.
  expect(left).toEqual([
    "artifact_shares",
    "llm_usage_actor_stats",
    "org_memory_proposals",
    "session_steps",
  ]);
});
