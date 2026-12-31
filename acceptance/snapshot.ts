// The Athlete Record at one moment, read through the tools, and how it
// differs between two.
import { documentPaths, documentText, reading } from "./reading";
import type { Tools } from "./throwaway";

/** A record's reported values by column. The columns that are empty are left out. */
type Row = Record<string, unknown>;

export type Snapshot = {
  /** Every table's records, by the table's name. */
  tables: Map<string, Row[]>;
  /** Every document's text, by its path. */
  documents: Map<string, string>;
};

export async function takeSnapshot(tools: Tools): Promise<Snapshot> {
  const query = async (sql: string) => {
    const result = await reading<{ columns: string[]; rows: unknown[][]; truncated: boolean }>(tools, "query", { sql });
    if (result.truncated) throw new Error(`The Athlete Record has too many records to compare: ${sql}`);
    return result;
  };

  const tables: Snapshot["tables"] = new Map();
  // The database's own tables, and the one that says which migrations are applied, aren't part of the Athlete Record.
  const names = await query(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations' ORDER BY name",
  );
  for (const [name] of names.rows) {
    const { columns, rows } = await query(`SELECT * FROM ${name} ORDER BY id`);
    const row = (values: unknown[]): Row => Object.fromEntries(columns.map((column, index) => [column, values[index]]).filter(([, value]) => value !== null));
    tables.set(String(name), rows.map(row));
  }

  const documents: Snapshot["documents"] = new Map();
  for (const path of await documentPaths(tools)) documents.set(path, await documentText(tools, path));
  return { tables, documents };
}

export type Changes = {
  /** The records that are only in one of the two. One that changed is there twice: as it was, then as it is. */
  records: { table: string; change: "removed" | "added"; row: Row }[];
  /** The documents whose text isn't the same, with null for one that isn't there. */
  documents: { path: string; before: string | null; after: string | null }[];
};

export function changesBetween(before: Snapshot, after: Snapshot): Changes {
  const tables = new Set([...before.tables.keys(), ...after.tables.keys()]);
  const paths = [...new Set([...before.documents.keys(), ...after.documents.keys()])].sort();
  return {
    records: [...tables].flatMap((table) => rowChanges(table, before.tables.get(table) ?? [], after.tables.get(table) ?? [])),
    documents: paths
      .map((path) => ({ path, before: before.documents.get(path) ?? null, after: after.documents.get(path) ?? null }))
      .filter(({ before, after }) => before !== after),
  };
}

function rowChanges(table: string, before: Row[], after: Row[]): Changes["records"] {
  const changes = [
    ...without(before, after).map((row) => ({ table, change: "removed" as const, row })),
    ...without(after, before).map((row) => ({ table, change: "added" as const, row })),
  ];
  // By id, so that a changed record's two versions are next to each other. The sort keeps "removed" before "added".
  const ids = [...new Set(changes.map(({ row }) => row.id))];
  return ids.flatMap((id) => changes.filter(({ row }) => row.id === id));
}

/** The rows that aren't among `others`. Of rows that are the same, as many as there are more of them. */
function without(rows: Row[], others: Row[]): Row[] {
  const left = others.map(sameness);
  return rows.filter((row) => {
    const at = left.indexOf(sameness(row));
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
}

/**
 * What a record is compared by. Numbered ids don't count: some tools write
 * records anew that they leave as they are, and those get another number.
 */
function sameness(row: Row): string {
  const { id, ...rest } = row;
  return JSON.stringify(typeof id === "number" ? rest : row);
}
