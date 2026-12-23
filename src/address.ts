// Where the server listens, as the server and the `coach` command (service/)
// both read it. `coach` runs before any dependency is installed, so this
// imports nothing but Node's own modules.
import { isIP } from "node:net";

/** Where the server listens. Port 0 picks a free one. */
export type Address = { host: string; port: number };

/** The address the settings give, or the default for what they leave out. Fails if the port isn't one. */
export function readAddress({ COACH_HOST: host, COACH_PORT: port }: NodeJS.Dict<string>): Address {
  if (port && !(/^\d+$/.test(port) && Number(port) <= 65535)) {
    throw new Error(`COACH_PORT must be a port number, not "${port}".`);
  }
  return { host: host || "127.0.0.1", port: Number(port || 8787) };
}

/** The URL of the MCP endpoint of a server that listens at `address`. */
export function endpointAt({ host, port }: Address): URL {
  return new URL(`http://${isIP(host) === 6 ? `[${host}]` : host}:${port}/mcp`);
}
