import type { Database, SqlValue, Statement } from "../core/stores";

// Emptying, copying and comparing whole databases. It names no tables, so it
// keeps up with the schema on its own.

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
  await db.batch(emptying(db, await recordTables(db)));
}

const emptying = (db: Database, tables: string[]): Statement[] =>
  tables.toReversed().map((table) => db.prepare(`DELETE FROM "${table}"`));

type Row = Record<string, SqlValue>;

const rowsOf = (db: Database, table: string): Promise<Row[]> => db.prepare(`SELECT * FROM "${table}" ORDER BY rowid`).all<Row>();

/**
 * Makes `db` hold exactly the record `source` holds, which has the same
 * schema. It's one transaction: if it fails, or is cut off, `db` still holds
 * the record it held.
 */
export async function replaceRecord(db: Database, source: Database): Promise<void> {
  const tables = await recordTables(source);
  const statements = emptying(db, tables);
  for (const table of tables) {
    for (const row of await rowsOf(source, table)) {
      const columns = Object.keys(row);
      const insert = `INSERT INTO "${table}" (${columns.map((name) => `"${name}"`).join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`;
      statements.push(db.prepare(insert).bind(...Object.values(row)));
    }
  }
  await db.batch(statements);
}

/** Whether the two databases hold the same record, down to the last id. */
export async function sameRecord(a: Database, b: Database): Promise<boolean> {
  const contents = async (db: Database) => {
    const tables = await db.tables();
    return JSON.stringify(await Promise.all(tables.map(async (table) => [table, await rowsOf(db, table)])));
  };
  return (await contents(a)) === (await contents(b));
}

/** How many rows each table of the record has. */
export async function countRows(db: Database): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const table of await db.tables()) {
    counts.set(table, (await db.prepare(`SELECT COUNT(*) AS n FROM "${table}"`).first<{ n: number }>())!.n);
  }
  return counts;
}
