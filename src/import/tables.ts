import type { Database } from "../core/stores";

// Whole-database operations the import needs: emptying a database, and dumping
// it as SQL to copy it to another one (the remote). They name no tables, so
// they keep up with the schema on their own.

/** The Athlete Record's tables, parents before the tables that reference them. */
async function recordTables(db: Database): Promise<string[]> {
  const names = await db.tables();
  const parents = new Map<string, string[]>();
  for (const name of names) {
    const keys = await db.prepare(`PRAGMA foreign_key_list("${name}")`).all<{ table: string }>();
    parents.set(name, keys.map((key) => key.table).filter((table) => table !== name));
  }
  const ordered: string[] = [];
  const visit = (table: string) => {
    if (ordered.includes(table)) return;
    for (const parent of parents.get(table) ?? []) visit(parent);
    ordered.push(table);
  };
  for (const name of names) visit(name);
  return ordered;
}

/** Empties every table, keeping the schema. */
export async function wipe(db: Database): Promise<void> {
  const tables = await recordTables(db);
  if (tables.length === 0) return;
  await db.batch(tables.reverse().map((table) => db.prepare(`DELETE FROM "${table}"`)));
}

/**
 * SQL statements that make another database with the same schema identical to
 * this one: they empty every table, then insert every row, ids included. Run
 * them in order.
 */
export async function dumpStatements(db: Database): Promise<string[]> {
  const tables = await recordTables(db);
  const statements = [...tables].reverse().map((table) => `DELETE FROM "${table}"`);
  for (const table of tables) {
    const rows = await db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all<Record<string, unknown>>();
    for (const row of rows) {
      const columns = Object.keys(row);
      statements.push(
        `INSERT INTO "${table}" (${columns.map((c) => `"${c}"`).join(", ")}) VALUES (${columns.map((c) => literal(row[c])).join(", ")})`,
      );
    }
  }
  return statements;
}

/** One SELECT returning each table's row count, as a column named after the table. */
export async function rowCountsQuery(db: Database): Promise<string> {
  const tables = await recordTables(db);
  return `SELECT ${tables.map((table) => `(SELECT COUNT(*) FROM "${table}") AS "${table}"`).join(", ")}`;
}

/** A value as an SQL literal. */
function literal(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`Can't dump the number ${value}.`);
    return String(value);
  }
  if (typeof value === "string") return `'${value.replaceAll("'", "''")}'`;
  throw new Error(`Can't dump a ${typeof value} value.`);
}
