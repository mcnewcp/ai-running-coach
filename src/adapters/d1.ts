import type { Database, SqlValue, Statement } from "../core/stores";

/** The core's database on Cloudflare D1. */
export function d1Database(d1: D1Database): Database {
  return {
    prepare: (sql) => new D1Statement(d1.prepare(sql)),
    async batch(statements) {
      const results = await d1.batch(statements.map((statement) => (statement as D1Statement).prepared));
      return results.map((result) => result.results);
    },
    // D1 has no read-only mode, but refuses ATTACH and most PRAGMAs (SQLITE_AUTH).
    async select(sql) {
      try {
        const [columns = [], ...rows] = await d1.prepare(sql).raw({ columnNames: true });
        return { columns: columns as string[], rows };
      } catch (error) {
        throw new Error(sqliteMessage(error), { cause: error });
      }
    },
    async tables() {
      const { results } = await d1
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' " +
            "AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name <> 'd1_migrations' ORDER BY name",
        )
        .all<{ name: string }>();
      return results.map(({ name }) => name);
    },
  };
}

class D1Statement implements Statement {
  constructor(readonly prepared: D1PreparedStatement) {}

  bind(...values: SqlValue[]): Statement {
    return new D1Statement(this.prepared.bind(...values));
  }

  first<Row>(): Promise<Row | null> {
    return this.prepared.first<Row>();
  }

  async all<Row>(): Promise<Row[]> {
    return (await this.prepared.all<Row>()).results;
  }

  async run(): Promise<void> {
    await this.prepared.run();
  }
}

/** SQLite's message, without the `D1_ERROR:` and `: SQLITE_ERROR` D1 puts around it. */
function sqliteMessage(error: unknown): string {
  return String(error instanceof Error ? error.message : error)
    .replace(/^D1_ERROR:\s*/, "")
    .replace(/:\s*SQLITE_\w+$/, "");
}
