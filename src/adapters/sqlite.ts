import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Database, SqlValue, Statement } from "../core/stores";

const MIGRATIONS = join(import.meta.dirname, "../../migrations");

/** How long to wait for another process's write to finish, e.g. an import's. */
const BUSY_MILLISECONDS = 5000;

export type ClosableDatabase = Database & { close(): void };

/**
 * Opens the core's database, the SQLite file at `file`, creating it if it
 * isn't there and applying any of `migrations` it hasn't had.
 */
export function openDatabase(file: string, migrations = MIGRATIONS): ClosableDatabase {
  const connection = new DatabaseSync(file, { timeout: BUSY_MILLISECONDS });
  migrate(connection, migrations);
  // For the query tool, so that SQLite itself refuses a write.
  const readOnly = new DatabaseSync(file, { readOnly: true, timeout: BUSY_MILLISECONDS });
  return databaseOn(connection, readOnly);
}

/** A database of its own in memory, with every migration applied. It's gone once closed, and never on disk. */
export function temporaryDatabase(): ClosableDatabase {
  const connection = new DatabaseSync(":memory:");
  migrate(connection, MIGRATIONS);
  const db = databaseOn(connection, connection);
  return {
    ...db,
    select(sql) {
      // A database in memory has one connection, so it's read-only just for this. Nothing in here awaits.
      connection.exec("PRAGMA query_only = ON");
      try {
        return db.select(sql);
      } finally {
        connection.exec("PRAGMA query_only = OFF");
      }
    },
  };
}

/** Opens the SQLite file at `file`, which must exist, to read only: nothing on disk changes, so it gets no migrations. */
export function readDatabase(file: string): ClosableDatabase {
  const connection = new DatabaseSync(file, { readOnly: true, timeout: BUSY_MILLISECONDS });
  return databaseOn(connection, connection);
}

/** The core's database on `connection`, with `query`'s statements on `readOnly`, which can be the same one. */
function databaseOn(connection: DatabaseSync, readOnly: DatabaseSync): ClosableDatabase {
  return {
    prepare: (sql) => new SqliteStatement(connection, sql, []),
    async batch(statements) {
      // Every tool call shares this connection, so nothing in here may await:
      // another call's statements would join the transaction.
      return transaction(connection, () => statements.map((statement) => (statement as SqliteStatement).rows()));
    },
    async select(sql) {
      const statement = readOnly.prepare(sql);
      statement.setReturnArrays(true);
      const rows = statement.all() as unknown as unknown[][];
      return { columns: statement.columns().map(({ name }) => name), rows };
    },
    async tables() {
      const rows = connection
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' " +
            "AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations' ORDER BY name",
        )
        .all() as { name: string }[];
      return rows.map(({ name }) => name);
    },
    close() {
      if (readOnly !== connection) readOnly.close();
      connection.close();
    },
  };
}

class SqliteStatement implements Statement {
  constructor(
    private readonly connection: DatabaseSync,
    private readonly sql: string,
    private readonly values: SqlValue[],
  ) {}

  bind(...values: SqlValue[]): Statement {
    return new SqliteStatement(this.connection, this.sql, values);
  }

  /** Runs it at once and returns every row. */
  rows(): unknown[] {
    return this.connection.prepare(this.sql).all(...this.values);
  }

  async first<Row>(): Promise<Row | null> {
    return (this.rows()[0] as Row | undefined) ?? null;
  }

  async all<Row>(): Promise<Row[]> {
    return this.rows() as Row[];
  }

  async run(): Promise<void> {
    this.rows();
  }
}

/** Applies each SQL file in `folder` the database hasn't had, in name order, and records its name. */
function migrate(connection: DatabaseSync, folder: string): void {
  connection.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)",
  );
  const files = readdirSync(folder).filter((name) => name.endsWith(".sql")).sort();
  for (const name of files) {
    transaction(connection, () => {
      if (connection.prepare("SELECT 1 FROM schema_migrations WHERE name = ?").get(name)) return;
      connection.exec(readFileSync(join(folder, name), "utf8"));
      connection.prepare("INSERT INTO schema_migrations (name) VALUES (?)").run(name);
    });
  }
}

/** Runs `work` in one transaction: if it fails, none of it happened. */
function transaction<T>(connection: DatabaseSync, work: () => T): T {
  connection.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    connection.exec("COMMIT");
    return result;
  } catch (error) {
    // SQLite has already rolled back after some errors, e.g. a full disk.
    if (connection.isTransaction) connection.exec("ROLLBACK");
    throw error;
  }
}
