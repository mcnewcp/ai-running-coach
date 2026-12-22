// The project's single test seam: tests call MCP tools through a real MCP
// client, over Streamable HTTP, against the Worker's MCP handler running in
// the Workers runtime with local D1 and R2. OAuth is skipped by calling the
// handler that sits behind it.
//
// With test/worker.ts (the entry point, for sign-in) and
// test/apply-migrations.ts, this is the harness: the only code that knows
// which runtime the tests run in. Test files use its helpers instead.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { createExecutionContext } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { onTestFinished } from "vitest";
import { d1Database } from "../src/adapters/d1";
import { r2DocumentStore } from "../src/adapters/r2";
import type { DocumentStore, Stores } from "../src/core/stores";
import { mcpApi } from "../src/worker";

/**
 * Connects an MCP client to the Worker. The client is closed when the test
 * finishes.
 */
export async function connect(): Promise<Client> {
  const transport = new StreamableHTTPClientTransport(new URL("http://localhost/mcp"), {
    fetch: (input, init) => {
      const request = new Request(input, init) as Request<unknown, IncomingRequestCfProperties>;
      // Real incoming requests always carry Host; the MCP handler checks it.
      request.headers.set("Host", new URL(request.url).host);
      return mcpApi.fetch(request, env, createExecutionContext());
    },
  });
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(transport);
  onTestFinished(() => client.close());
  return client;
}

/** The stores the tools use, for running the import into them. */
export const stores: Stores = { db: d1Database(env.DB), documents: r2DocumentStore(env.DOCUMENTS) };

/**
 * Empties every table, keeping the schema. Storage is shared by the tests in
 * one file, so call it in `beforeEach` when tests need a blank Athlete Record.
 * It names no tables, so it stays out of the schema's way.
 */
export async function resetDatabase(): Promise<void> {
  const { db } = stores;
  const tables = await db.tables();
  if (tables.length === 0) return;
  await db.batch([
    db.prepare("PRAGMA defer_foreign_keys = on"),
    ...tables.map((name) => db.prepare(`DELETE FROM "${name}"`)),
  ]);
}

/** The names of the migrations the database has had, in order. */
export async function appliedMigrations(): Promise<string[]> {
  const rows = await stores.db.prepare("SELECT name FROM d1_migrations ORDER BY id").all<{ name: string }>();
  return rows.map((row) => row.name);
}

/** The names of the migrations in migrations/, in order. */
export const migrations: string[] = env.TEST_MIGRATIONS.map((migration) => migration.name);

/** The Coaching Framework's documents by path, and every file path in the repo. */
export const framework = env.FRAMEWORK;

/** Calls a tool that is expected to succeed and returns its structured output. */
export async function callTool(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<Record<string, unknown>> {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) {
    throw new Error(`Tool ${name} failed: ${JSON.stringify(result.content)}`);
  }
  if (!result.structuredContent) {
    throw new Error(`Tool ${name} returned no structured output`);
  }
  return result.structuredContent as Record<string, unknown>;
}

/** Calls a tool that is expected to fail and returns its error text. */
export async function callToolExpectingError(
  client: Client,
  name: string,
  args: Record<string, unknown> = {},
): Promise<string> {
  const result = await client.callTool({ name, arguments: args });
  if (!result.isError) {
    throw new Error(`Tool ${name} succeeded unexpectedly: ${JSON.stringify(result.structuredContent)}`);
  }
  return result.content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
}

/**
 * A vault as the runner has it in Obsidian: every file, with none of the
 * tools' rules about paths or versions.
 */
export type Vault = {
  /** Saves a file, new or not, over whatever is there. */
  save(path: string, content: string): Promise<void>;
  /** The file's content, or null if there isn't one. */
  read(path: string): Promise<string | null>;
  delete(path: string): Promise<void>;
  /** Every file as [path, version, content], hidden ones included, sorted by path. */
  files(): Promise<[path: string, version: string, content: string][]>;
};

function vaultIn(bucket: R2Bucket): Vault {
  const read = async (path: string) => (await (await bucket.get(path))?.text()) ?? null;
  return {
    async save(path, content) {
      await bucket.put(path, content);
    },
    read,
    delete: (path) => bucket.delete(path),
    async files() {
      const files = await r2DocumentStore(bucket).list("");
      return Promise.all(
        files.map(async ({ path, version }): Promise<[string, string, string]> => [path, version, (await read(path))!]),
      );
    },
  };
}

/**
 * Stands in for the runner editing the vault in Obsidian, which reaches the
 * documents directly, not through the tools.
 */
export const obsidian = vaultIn(env.DOCUMENTS);

/** The import's second document store, standing in for the remote one it copies the vault to. */
export const remote: { documents: DocumentStore; vault: Vault } = {
  documents: r2DocumentStore(env.REMOTE_DOCUMENTS),
  vault: vaultIn(env.REMOTE_DOCUMENTS),
};

/**
 * Empties the vault, hidden files included. Storage is shared by the tests in
 * one file, so call it in `beforeEach` when tests need a blank vault.
 */
export async function resetDocuments(): Promise<void> {
  const files = await stores.documents.list("");
  await stores.documents.delete(files.map(({ path }) => path));
}

/**
 * Writes `content` as the Runner Profile through `write_document`, creating
 * it or replacing the current one.
 */
export async function writeRunnerProfile(client: Client, content: string): Promise<void> {
  const path = "Runner Profile.md";
  const listed = await callTool(client, "list_documents", { prefix: path });
  const existing = (listed.documents as { path: string; version: string }[]).find((d) => d.path === path);
  const condition = existing ? { expected_version: existing.version } : { create_only: true };
  const written = await callTool(client, "write_document", { path, content, ...condition });
  if (written.status !== "written") throw new Error(`Couldn't write the Runner Profile: ${JSON.stringify(written)}`);
}
