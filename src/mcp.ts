import { McpServer } from "@modelcontextprotocol/server";
import type { Clock } from "./clock";
import type { Stores } from "./core/stores";
import { registerBodyCompScanTools } from "./tools/body-comp-scans";
import { registerCheckInTools } from "./tools/check-ins";
import { registerDocumentTools } from "./tools/documents";
import { registerProgramTools } from "./tools/programs";
import { registerQueryTools } from "./tools/query";
import { registerRaceResultTools } from "./tools/race-results";
import { registerRunTools } from "./tools/runs";
import { registerSessionTools } from "./tools/session";
import { registerShoeTools } from "./tools/shoes";
import { registerStrengthSessionTools } from "./tools/strength-sessions";

/**
 * The MCP tools, over the Athlete Record in `stores`. Each is a thin wrapper
 * over the domain core, named in the domain language (GLOSSARY.md), and
 * registered by its area's module in src/tools/. `clock` and `backupState` are
 * as `serve` takes them.
 */
export function createServer(stores: Stores, clock: Clock, backupState: string | null): McpServer {
  const server = new McpServer({ name: "ai-running-coach", version: "0.1.0" });
  registerSessionTools(server, stores, clock, backupState);
  registerProgramTools(server, stores);
  registerRunTools(server, stores, clock);
  registerShoeTools(server, stores);
  registerDocumentTools(server, stores);
  registerStrengthSessionTools(server, stores);
  registerCheckInTools(server, stores);
  registerBodyCompScanTools(server, stores);
  registerRaceResultTools(server, stores);
  registerQueryTools(server, stores);
  return server;
}
