import { resolve } from "node:path";
import type { Address } from "./server";

/** What the server is told by its environment (README, "Running the server"). */
export type Config = {
  /** The SQLite file. */
  database: string;
  /** The documents folder. */
  documents: string;
  address: Address;
};

/** Reads the configuration, or fails saying what to set. */
export function readConfig(env: Record<string, string | undefined>): Config {
  const { COACH_DATABASE: database, COACH_DOCUMENTS: documents, COACH_HOST: host, COACH_PORT: port } = env;
  if (!database || !documents) {
    // No defaults: a wrong guess would quietly start a second, empty Athlete Record.
    throw new Error("Set COACH_DATABASE to the database file and COACH_DOCUMENTS to the documents folder.");
  }
  if (port && !(/^\d+$/.test(port) && Number(port) <= 65535)) {
    throw new Error(`COACH_PORT must be a port number, not "${port}".`);
  }
  return {
    database: resolve(database),
    documents: resolve(documents),
    address: { host: host || "127.0.0.1", port: Number(port || 8787) },
  };
}
