// `coach restore`: brings a backup back into a folder of its own, never over
// the real stores, and shows that it works by serving it and comparing its
// counts with the running service's. It prints counts and nothing else from
// the Athlete Record.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { isWithin, placesOf, Problem, realPath, type ServiceConfig } from "./config.ts";
import { backupOf, checkPassword, ownSnapshot, restic, TAG } from "./restic.ts";
import { withServer } from "./server.ts";

/** Restores `snapshot` into `folder`, and returns whether its counts are the running service's. */
export async function restore(config: ServiceConfig, folder: string, snapshot = "latest"): Promise<boolean> {
  const backup = backupOf(config);
  const target = realPath(resolve(folder));
  for (const [name, place] of [...placesOf(config, realPath), ["COACH_BACKUP_REPOSITORY", realPath(backup.repository)] as const]) {
    if (isWithin(target, place)) throw new Problem(`${target} is in ${name} (${place}). Restore into a new folder elsewhere.`);
  }
  if (existsSync(target) && readdirSync(target).length > 0) throw new Problem(`${target} isn't empty. Restore into a new folder.`);
  checkPassword(backup);
  // Only for "latest" does restic itself go by the tag.
  const id = snapshot === "latest" ? snapshot : ownSnapshot(backup, snapshot);
  process.umask(0o077);
  mkdirSync(target, { recursive: true });
  restic(backup, ["restore", id, "--tag", TAG, "--target", target, "--verify"]);
  console.log(`Restored into ${target}: record.sqlite and documents/.\n`);

  const restored = await countsOf({ database: join(target, "record.sqlite"), documents: join(target, "documents") });
  let live: Map<string, number> | null = null;
  let problem = "";
  try {
    live = await withServer(config, (server) => server.counts());
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    problem = error.message;
  }

  const line = (mark: string, ...cells: (string | number)[]) => console.log(`${mark} ${String(cells[0]).padEnd(20)}${cells.slice(1).map((cell) => String(cell).padStart(9)).join("")}`.trimEnd());
  line(" ", "", "restored", ...(live ? ["service"] : []));
  if (live === null) {
    for (const [name, count] of restored) line("-", name, count);
    console.log(`\nThere's nothing to compare it with. ${problem}`);
    return false;
  }
  let same = true;
  for (const name of new Set([...restored.keys(), ...live.keys()])) {
    const [mine, its] = [restored.get(name) ?? "none", live.get(name) ?? "none"];
    same &&= mine === its;
    line(mine === its ? "✓" : "✗", name, mine, its);
  }
  console.log(same ? "\nEvery count matches." : "\nThe counts differ. If the record changed after the backup was made, make a new one and restore that.");
  return same;
}

/** The counts a server gives for the stores at `database` and `documents`: this copy's own, started just for that. */
async function countsOf(stores: { database: string; documents: string }): Promise<Map<string, number>> {
  const server = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
    cwd: join(import.meta.dirname, ".."),
    env: { PATH: process.env.PATH, COACH_DATABASE: stores.database, COACH_DOCUMENTS: stores.documents, COACH_HOST: "127.0.0.1", COACH_PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    let output = "";
    for await (const chunk of server.stdout) {
      output += String(chunk);
      const port = /http:\/\/127\.0\.0\.1:(\d+)\/mcp\n/.exec(output)?.[1];
      if (port) return await withServer({ host: "127.0.0.1", port: Number(port) }, (server) => server.counts());
    }
    throw new Problem("The restored copy couldn't be served, so it wasn't checked.");
  } finally {
    server.kill();
  }
}
