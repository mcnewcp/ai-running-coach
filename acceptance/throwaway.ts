// The server an Acceptance Run starts for one scenario, on stores of its own
// that go when the scenario is over.
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { folderDocumentStore } from "../src/adapters/folder";
import { openDatabase } from "../src/adapters/sqlite";
import type { Clock } from "../src/clock";
import { serve } from "../src/server";
import { type ConfiguredStores, refuseConfigured } from "./configured";
import type { ToolCall } from "./tool-call";

export type ThrowawayServer = {
  url: URL;
  /** Makes an empty folder that goes with the server, for a program to work in. */
  folder(name: string): string;
  /** Stops the server and removes its stores and folders. */
  close(): Promise<void>;
};

/** What a tool returned: its output, or the error's text if it failed. */
export type ToolResult = { failed: boolean; output: unknown };

/** Calls the server's tools, as the coach does. */
export type Tools = { call(call: ToolCall): Promise<ToolResult>; close(): Promise<void> };

export type ThrowawayOptions = {
  clock: Clock;
  /** The folder to make the server's own folder in. */
  temporary: string;
  /** Stores that are somebody's, to stay out of. */
  configured: ConfiguredStores[];
};

/** Every server a run in this process started. */
const started = new WeakSet<ThrowawayServer>();

/** Starts a server on an empty Athlete Record, or refuses if its stores would be in with the configured ones. */
export async function startThrowaway({ clock, temporary, configured }: ThrowawayOptions): Promise<ThrowawayServer> {
  refuseConfigured(temporary, configured);
  const home = mkdtempSync(join(temporary, "ai-running-coach-acceptance-"));
  const folder = (name: string) => {
    mkdirSync(join(home, name));
    return join(home, name);
  };
  const remove = () => rmSync(home, { recursive: true, force: true });
  // Also when the run is cut off.
  process.once("exit", remove);

  const db = openDatabase(join(folder("store"), "record.sqlite"));
  const server = await serve({ db, documents: folderDocumentStore(folder("vault")) }, { host: "127.0.0.1", port: 0 }, { clock });
  const throwaway: ThrowawayServer = {
    url: server.url,
    folder,
    async close() {
      await server.close();
      db.close();
      remove();
      process.off("exit", remove);
    },
  };
  started.add(throwaway);
  return throwaway;
}

/** Connects to a server that `startThrowaway` started. Any other is refused: it could have a real Athlete Record. */
export async function connectTo(server: ThrowawayServer): Promise<Tools> {
  if (!started.has(server)) throw new Error("An Acceptance Run refuses to use a server it didn't start.");
  const client = new Client({ name: "acceptance-run", version: "0.0.0" });
  await client.connect(new StreamableHTTPClientTransport(server.url));
  return {
    async call({ tool, args }) {
      try {
        const { isError = false, structuredContent, content } = await client.callTool({ name: tool, arguments: args });
        const text = content.map((block) => (block.type === "text" ? block.text : "")).join("\n");
        return { failed: isError, output: isError ? text : (structuredContent ?? text) };
      } catch (error) {
        // The server hasn't got the tool, or can't be reached.
        return { failed: true, output: (error as Error).message };
      }
    },
    close: () => client.close(),
  };
}
