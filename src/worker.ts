import { createMcpHandler } from "agents/mcp/server";
import { d1Database } from "./adapters/d1";
import { r2DocumentStore } from "./adapters/r2";
import { createServer } from "./mcp";

/**
 * The MCP API on the Worker: its `/mcp` route, behind OAuth (src/auth), with
 * the stores on its D1 and R2 bindings. Tests call it directly.
 */
export const mcpApi = {
  fetch(request, env, ctx) {
    const stores = { db: d1Database(env.DB), documents: r2DocumentStore(env.DOCUMENTS) };
    return createMcpHandler(() => createServer(stores))(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
