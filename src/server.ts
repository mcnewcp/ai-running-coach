import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, localhostAllowedOrigins, validateOriginHeader } from "@modelcontextprotocol/server";
import { createServer as createHttpServer, type IncomingMessage } from "node:http";
import { type AddressInfo, isIP } from "node:net";
import { type Address, endpointAt } from "./address";
import type { Clock } from "./clock";
import type { Stores } from "./core/stores";
import { createServer } from "./mcp";

/** How long requests still running get to finish when the server closes. */
const GRACE_MILLISECONDS = 2000;

/**
 * Serves the MCP tools over Streamable HTTP on `/mcp`, and nothing else.
 * There's no sign-in: whoever can reach `address` can use the Athlete Record,
 * so it must never be one the internet can reach (ADR 0005). The tools that work
 * out what day it is (`today`, `get_coaching_context` and `check_mileage_cap`)
 * go by `clock`. SQL doesn't: `date('now')` in a `query` is the machine's own
 * time. `backupState` is the folder where the nightly backup keeps its report,
 * or null if there's no backup.
 */
export async function serve(
  stores: Stores,
  address: Address,
  { clock, backupState = null }: { clock: Clock; backupState?: string | null },
): Promise<{ url: URL; close(): Promise<void> }> {
  // Only the error: requests and results hold Athlete Record data.
  const onerror = (error: Error) => console.error(`MCP request failed: ${error.message}`);
  // Stateless: each request gets its own McpServer, over the same stores.
  const mcp = createMcpHandler(() => createServer(stores, clock, backupState), { onerror });
  const handle = toNodeHandler(mcp, { onerror });

  const http = createHttpServer((request, response) => {
    if (!isOwnClient(request, address.host)) return void response.writeHead(403).end();
    if (request.url?.split("?")[0] !== "/mcp") return void response.writeHead(404).end();
    void handle(request, response);
  });
  await new Promise<void>((resolve, reject) => {
    http.once("error", reject);
    http.listen(address.port, address.host, resolve);
  });

  const { port } = http.address() as AddressInfo;
  return {
    url: endpointAt({ host: address.host, port }),
    async close() {
      const closed = new Promise((resolve) => http.close(resolve));
      http.closeIdleConnections();
      const force = setTimeout(() => http.closeAllConnections(), GRACE_MILLISECONDS);
      await closed;
      clearTimeout(force);
      await mcp.close();
    },
  };
}

/**
 * Whether a request came from an MCP client and not from a web page the
 * runner has open, which could otherwise reach a server with no sign-in. A
 * page's requests carry its Origin. If it has pointed its own domain at this
 * server's address (DNS rebinding), they carry that domain as the Host. An IP
 * address can't be pointed anywhere, so any is fine.
 */
function isOwnClient(request: IncomingMessage, listeningHost: string): boolean {
  if (!validateOriginHeader(request.headers.origin, localhostAllowedOrigins()).ok) return false;
  const host = (request.headers.host ?? "").replace(/:\d+$/, "").replace(/^\[(.*)\]$/, "$1").toLowerCase();
  return host === "localhost" || host === listeningHost.toLowerCase() || isIP(host) !== 0;
}
