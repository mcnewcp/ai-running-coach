import type { Database } from "../core/stores";

// Emptying a whole database. It names no tables, so it keeps up with the
// schema on its own.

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
