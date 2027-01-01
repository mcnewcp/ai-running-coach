// The project's single test seam: tests call MCP tools through a real MCP
// client, over Streamable HTTP, against the server that `npm start` runs.
//
// Vitest loads this module afresh for each test file, so each file gets its
// own server, database and documents folder, in a temporary folder that goes
// when the file's tests are done.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, onTestFinished } from "vitest";
import { folderDocumentStore } from "../src/adapters/folder";
import { openDatabase } from "../src/adapters/sqlite";
import { systemClock } from "../src/clock";
import type { Stores } from "../src/core/stores";
import { serve } from "../src/server";

const temporary = mkdtempSync(join(tmpdir(), "ai-running-coach-test-"));

/** Where this test file's stores are on disk. */
export const storage = { database: join(temporary, "store/record.sqlite"), documents: join(temporary, "vault") };
mkdirSync(dirname(storage.database));
mkdirSync(storage.documents);

const db = openDatabase(storage.database);

let change: (() => void) | undefined;

/**
 * Makes the runner or the sync client act in the middle of a document write:
 * runs `next` during the next one that gets as far as the disk, when its
 * content is staged and about to be put in place.
 */
export function duringNextWrite(next: () => void): void {
  change = next;
  onTestFinished(() => (change = undefined));
}

/** The stores the tools use, for running the import into them. */
export const stores: Stores = {
  db,
  documents: folderDocumentStore(storage.documents, {
    onStaged() {
      const now = change;
      change = undefined;
      now?.();
    },
  }),
};

const server = await serve(stores, { host: "127.0.0.1", port: 0 }, { clock: systemClock });

/** The server's MCP endpoint. */
export const url = server.url;

afterAll(async () => {
  await server.close();
  db.close();
  rmSync(temporary, { recursive: true });
});

/**
 * Starts another server on the same database and the documents folder
 * `documents`, as after a restart, and returns its endpoint. It's closed when
 * the test finishes.
 */
export async function serveFolder(documents: string): Promise<URL> {
  const another = await serve({ db, documents: folderDocumentStore(documents) }, { host: "127.0.0.1", port: 0 }, { clock: systemClock });
  onTestFinished(() => another.close());
  return another.url;
}

/**
 * Starts another server on this test file's stores, where it's always `now`,
 * and returns its endpoint. `backupState` is the folder with the nightly
 * backup's report, if there is one. It's closed when the test finishes.
 */
export async function serveAt(now: Date, backupState: string | null = null): Promise<URL> {
  const another = await serve(stores, { host: "127.0.0.1", port: 0 }, { clock: () => now, backupState });
  onTestFinished(() => another.close());
  return another.url;
}

/**
 * Runs `use` with a client of a server on the stores at `database` and
 * `documents`, which another process made. The server is stopped again
 * afterwards, so that the next process can have them.
 */
export async function withServerOn<T>(at: { database: string; documents: string }, use: (client: Client) => Promise<T>): Promise<T> {
  const db = openDatabase(at.database);
  try {
    const another = await serve({ db, documents: folderDocumentStore(at.documents) }, { host: "127.0.0.1", port: 0 }, { clock: systemClock });
    try {
      return await use(await connect(another.url));
    } finally {
      await another.close();
    }
  } finally {
    db.close();
  }
}

/**
 * Connects an MCP client to this test file's server, or to the one at
 * `endpoint`. The client is closed when the test finishes.
 */
export async function connect(endpoint: URL = url): Promise<Client> {
  const client = new Client({ name: "test-client", version: "0.0.0" });
  await client.connect(new StreamableHTTPClientTransport(endpoint));
  onTestFinished(() => client.close());
  return client;
}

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
 * Stands in for the runner editing the vault in Obsidian, which reaches the
 * files directly, with none of the tools' rules about paths or versions.
 */
export const obsidian = {
  /** Saves a file, new or not, over whatever is there. */
  save(path: string, content: string): void {
    const file = join(storage.documents, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  },
  /** The file's content. Fails if there isn't one. */
  read: (path: string): string => readFileSync(join(storage.documents, path), "utf8"),
  /** Deletes the file. Fails if there isn't one. */
  delete: (path: string): void => rmSync(join(storage.documents, path)),
};

/**
 * Empties the vault, hidden files included. Storage is shared by the tests in
 * one file, so call it in `beforeEach` when tests need a blank vault.
 */
export function resetDocuments(): void {
  for (const name of readdirSync(storage.documents)) rmSync(join(storage.documents, name), { recursive: true });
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
