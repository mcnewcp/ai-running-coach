// The installed server, seen as any MCP client on this machine sees it.
import { type Address, endpointAt } from "../src/address.ts";
import { Problem } from "./config.ts";

const TIMEOUT_MILLISECONDS = 5000;

export type InstalledServer = {
  /** The names of the tools it offers. */
  tools(): Promise<string[]>;
  /** Calls a tool. Returns null if it worked, or what went wrong. Never what it returned, which is Athlete Record data. */
  problemWith(tool: string, args: Record<string, unknown>): Promise<string | null>;
  /** How many rows each table has, by `query`, and how many documents there are, by `list_documents`. */
  counts(): Promise<Map<string, number>>;
};

/** Connects to the server at `address`, and closes the connection when `use` is done. */
export async function withServer<T>(address: Address, use: (server: InstalledServer) => Promise<T>): Promise<T> {
  const url = endpointAt(address);
  // Only here, because it's a dependency: until a copy is deployed there may be none.
  const { Client, StreamableHTTPClientTransport } = await import("@modelcontextprotocol/client").catch(() => {
    throw new Problem("The MCP client isn't installed here. Use the deployed copy's coach command, or run npm ci first.");
  });
  const client = new Client({ name: "coach-service-check", version: "0.0.0" });
  try {
    await client.connect(new StreamableHTTPClientTransport(url), { timeout: TIMEOUT_MILLISECONDS });
  } catch (error) {
    throw new Problem(`Nothing answers MCP at ${url}: ${reasonOf(error)}`);
  }
  const result = async (name: string, args: Record<string, unknown>) => {
    const { isError, structuredContent } = await client.callTool({ name, arguments: args }, { timeout: TIMEOUT_MILLISECONDS });
    if (isError) throw new Problem(`The server at ${url} couldn't answer ${name}.`);
    return structuredContent as Record<string, unknown[]>;
  };
  try {
    return await use({
      async tools() {
        return (await client.listTools(undefined, { timeout: TIMEOUT_MILLISECONDS })).tools.map(({ name }) => name);
      },
      async problemWith(name, args) {
        try {
          const { isError, content } = await client.callTool({ name, arguments: args }, { timeout: TIMEOUT_MILLISECONDS });
          return isError ? content.map((part) => (part.type === "text" ? part.text : "")).join(" ") : null;
        } catch (error) {
          return reasonOf(error);
        }
      },
      async counts() {
        const { rows: tables } = await result("query", {
          sql: "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        });
        const counted = (tables as [string][]).map(([name]) => `SELECT '${name}', (SELECT COUNT(*) FROM "${name}")`);
        const { rows } = await result("query", { sql: counted.join(" UNION ALL ") });
        const { documents } = await result("list_documents", {});
        return new Map([...(rows as [string, number][]), ["documents", documents!.length]]);
      },
    });
  } finally {
    await client.close();
  }
}

/** An error's message, or its cause's when that says more: `fetch` only says that it failed. */
function reasonOf(error: unknown): string {
  const { message, cause } = error as Error;
  return cause instanceof Error && cause.message ? cause.message : message;
}
