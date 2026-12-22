// The installed server, seen as any MCP client on this machine sees it.
import { isIP } from "node:net";
import { Problem, type ServiceConfig } from "./config.ts";

const TIMEOUT_MILLISECONDS = 5000;

export type InstalledServer = {
  /** The names of the tools it offers. */
  tools(): Promise<string[]>;
  /** Calls a tool. Returns null if it worked, or what went wrong. Never what it returned, which is Athlete Record data. */
  problemWith(tool: string, args: Record<string, unknown>): Promise<string | null>;
};

/** Connects to the server the configuration describes, and closes the connection when `use` is done. */
export async function withServer<T>({ host, port }: ServiceConfig, use: (server: InstalledServer) => Promise<T>): Promise<T> {
  const url = new URL(`http://${isIP(host) === 6 ? `[${host}]` : host}:${port}/mcp`);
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
