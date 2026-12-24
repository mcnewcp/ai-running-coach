// `coach backup`: one backup of the database and the documents to the restic
// repository on the drive. ai-running-coach-backup.service runs it every
// night, in its fence. Nothing it says or reports comes from the Athlete Record.
import { cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { backup as copyOnline, DatabaseSync } from "node:sqlite";
import { readBackupReport, writeBackupReport } from "../src/backup-state.ts";
import { type BackupConfig, Problem, type ServiceConfig } from "./config.ts";
import { backupOf, checkPassword, restic, TAG } from "./restic.ts";

/** How many days' snapshots are kept. */
const DAYS = 14;
/** How long to wait for the server's write to finish. */
const BUSY_MILLISECONDS = 30_000;

/** Makes a backup and reports how it went. Fails if it didn't work. */
export async function backUp(config: ServiceConfig): Promise<void> {
  const backup = backupOf(config);
  process.umask(0o077);
  const started = new Date().toISOString();
  let lastSuccess: string | null = null;
  try {
    lastSuccess = readBackupReport(backup.state)?.lastSuccess ?? null;
  } catch {
    // It can't be read, so it's written afresh.
  }
  const report = (finished: string | null, problem: string | null) => writeBackupReport(backup.state, { started, finished, problem, lastSuccess });
  try {
    // First, so that a run that's cut off shows.
    report(null, null);
  } catch (error) {
    throw new Problem(`The backup can't report how it goes, so it didn't start: ${(error as Error).message}. Its unit makes that folder: start it with sudo systemctl start.`);
  }

  try {
    await store(config, backup);
  } catch (error) {
    const { message } = error as Error;
    report(new Date().toISOString(), message);
    throw new Problem(`The backup failed. ${message}`);
  }
  lastSuccess = new Date().toISOString();
  report(lastSuccess, null);
  console.log("The backup is made and checked.");
}

async function store(config: ServiceConfig, backup: BackupConfig): Promise<void> {
  checkDrive(config, backup);
  checkPassword(backup);
  // What's stored is a copy made here, always at the same place, so that a
  // snapshot holds just record.sqlite and documents/, whatever the machine's paths.
  const copy = join(backup.state, "copy");
  // A run that was cut off may have left one.
  rmSync(copy, { recursive: true, force: true });
  mkdirSync(copy);
  try {
    await copyDatabase(config.database, join(copy, "record.sqlite"));
    copyDocuments(config.documents, join(copy, "documents"));
    // Only a lock whose restic is gone, left by a run that was cut off.
    restic(backup, ["unlock"]);
    restic(backup, ["backup", "--tag", TAG, "record.sqlite", "documents"], copy);
  } finally {
    rmSync(copy, { recursive: true, force: true });
  }
  // As one group: otherwise restic would keep this many for each machine's name the snapshots carry.
  restic(backup, ["forget", "--tag", TAG, "--group-by", "", "--keep-daily", String(DAYS), "--prune"]);
  // It's small, so all of it is read back, every night: a drive that's going bad shows before it's needed.
  restic(backup, ["check", "--read-data"]);
}

/** Copies the database with SQLite's online backup, which is right whatever the server does meanwhile, and checks the copy. */
async function copyDatabase(database: string, to: string): Promise<void> {
  const live = open(database);
  try {
    await copyOnline(live, to);
  } finally {
    live.close();
  }
  const copy = open(to);
  try {
    const [first] = copy.prepare("PRAGMA integrity_check").all() as { integrity_check: string }[];
    if (first?.integrity_check !== "ok") throw new Problem("The database is damaged: SQLite's integrity check of the copy failed.");
  } finally {
    copy.close();
  }
}

function open(file: string): DatabaseSync {
  try {
    return new DatabaseSync(file, { readOnly: true, timeout: BUSY_MILLISECONDS });
  } catch (error) {
    throw new Problem(`${file} couldn't be opened: ${(error as Error).message}.`);
  }
}

/** Copies the documents folder with everything in it. A file can go while that happens, since the sync client shares the folder, so it tries again. */
function copyDocuments(documents: string, to: string): void {
  for (let attempt = 1; ; attempt++) {
    try {
      return cpSync(documents, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    } catch (error) {
      if (attempt === 3) throw new Problem(`The documents couldn't be copied: ${(error as Error).message}.`);
      rmSync(to, { recursive: true, force: true });
    }
  }
}

type Mount = { device: string; at: string };

/**
 * Fails unless the repository is on a drive mounted at COACH_BACKUP_DRIVE.
 * Without the drive, that's an ordinary folder on the machine's own disk, and
 * a backup there would look like one that worked.
 *
 * In the fence the repository's folder is a mount of its own, whichever disk
 * it's on. So it isn't enough that something is mounted: it mustn't be one of
 * the disks that hold the system and the stores.
 */
function checkDrive(config: ServiceConfig, { drive, repository }: BackupConfig): void {
  const mounts = readFileSync("/proc/self/mountinfo", "utf8").trimEnd().split("\n").map((line): Mount => {
    const [, , device, , at] = line.split(" ");
    return { device: device!, at: at!.replace(/\\([0-7]{3})/g, (_, code: string) => String.fromCharCode(parseInt(code, 8))) };
  });
  /** What's mounted at `path` or nearest above it. Of two at one place, the later one covers the other. */
  const mountOf = (path: string) =>
    mounts
      .filter(({ at }) => at === "/" || path === at || path.startsWith(`${at}/`))
      .reduce((nearest, mount) => (mount.at.length >= nearest.at.length ? mount : nearest));
  const there = mountOf(repository);
  const own = ["/", config.databaseFolder, config.documents].map((path) => mountOf(path).device);
  if (there.at.length < drive.length || own.includes(there.device)) {
    throw new Problem(`The backup drive isn't mounted at ${drive}, or has no folder ${repository}. Nothing was written.`);
  }
}
