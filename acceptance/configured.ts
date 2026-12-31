import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseEnv } from "node:util";
import { DEFAULT_CONFIG_FILE, isWithin, realPath } from "../service/config.ts";

/** Where a configuration keeps an Athlete Record. */
export type ConfiguredStores = { database?: string; documents?: string };

/**
 * The stores that are somebody's: those the environment `env` names, those
 * the `.env` file of the checkout does, which `npm start` reads, and those of
 * the installed service.
 */
export function configuredStores(env: NodeJS.Dict<string>, checkout: string, serviceConfig = DEFAULT_CONFIG_FILE): ConfiguredStores[] {
  const named = ({ COACH_DATABASE, COACH_DOCUMENTS }: NodeJS.Dict<string>, from: string): ConfiguredStores => ({
    database: COACH_DATABASE ? resolve(from, COACH_DATABASE) : undefined,
    documents: COACH_DOCUMENTS ? resolve(from, COACH_DOCUMENTS) : undefined,
  });
  const files = [resolve(checkout, ".env"), serviceConfig].filter((file) => existsSync(file));
  return [named(env, process.cwd()), ...files.map((file) => named(parseEnv(readFileSync(file, "utf8")), dirname(file)))].filter(
    ({ database, documents }) => database || documents,
  );
}

/** Fails if a store made in `folder` would be in with configured ones. */
export function refuseConfigured(folder: string, configured: ConfiguredStores[]): void {
  const place = realPath(folder);
  for (const { database, documents } of configured) {
    const taken = [...(database ? [dirname(database)] : []), ...(documents ? [documents] : [])];
    if (taken.some((store) => isWithin(place, realPath(store)))) {
      throw new Error(
        "An Acceptance Run refuses to run in the configured database's folder or the configured documents folder. " +
          "Set TMPDIR to a folder outside them.",
      );
    }
  }
}
