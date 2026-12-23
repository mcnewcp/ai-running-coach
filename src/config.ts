import { resolve } from "node:path";
import { type Address, readAddress } from "./address";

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
  const { COACH_DATABASE: database, COACH_DOCUMENTS: documents } = env;
  if (!database || !documents) {
    // No defaults: a wrong guess would quietly start a second, empty Athlete Record.
    throw new Error("Set COACH_DATABASE to the database file and COACH_DOCUMENTS to the documents folder.");
  }
  return {
    database: resolve(database),
    documents: resolve(documents),
    address: readAddress(env),
  };
}
