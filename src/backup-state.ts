// The nightly backup's report on itself. `coach backup` (service/) writes it,
// and `coach status` and the server read it. `coach` runs before any
// dependency is installed, so this imports nothing but Node's own modules.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** The backup's own folder, which its unit gives it (StateDirectory=). The service sees it, to read. */
export const BACKUP_STATE = "/var/lib/ai-running-coach-backup";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** A night is missed once the last good backup is this old. A nightly one never gets there, even if it's slow. */
const OVERDUE = 36 * HOUR;
/** How long a run can take: the unit's TimeoutStartSec, which is made from this, and after which it's killed. */
export const LONGEST_RUN_MINUTES = 30;

/** Times are ISO 8601. */
export type BackupReport = {
  /** When the last run started. */
  started: string;
  /** When it ended, or null if it hasn't, or was cut off. */
  finished: string | null;
  /** Why it failed. For the runner on the machine only: it can name paths. */
  problem: string | null;
  /** When the last run that worked ended. */
  lastSuccess: string | null;
};

const fileIn = (folder: string) => join(folder, "status.json");

/** The report in `folder`, or null if no backup has run. Fails if it can't be read. */
export function readBackupReport(folder: string): BackupReport | null {
  try {
    return JSON.parse(readFileSync(fileIn(folder), "utf8")) as BackupReport;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export function writeBackupReport(folder: string, report: BackupReport): void {
  const file = fileIn(folder);
  writeFileSync(`${file}.new`, `${JSON.stringify(report, null, 2)}\n`);
  renameSync(`${file}.new`, file);
}

export type BackupStanding = {
  /** What's wrong, if anything. "overdue" is also what's left of a run that failed before it could record anything. */
  wrong: "never" | "failed" | "overdue" | null;
  /** Why, when it's known. */
  problem: string | null;
  /** How long ago the last good backup was, e.g. "9 hours ago", or null if there's none. */
  lastGood: string | null;
};

/** How the backups stand at `now`. */
export function backupStanding(report: BackupReport | null, now: Date): BackupStanding {
  const since = (time: string) => now.getTime() - Date.parse(time);
  const lastGood = report?.lastSuccess ? ago(since(report.lastSuccess)) : null;
  const standing = (wrong: BackupStanding["wrong"], problem: string | null = null) => ({ wrong, problem, lastGood });

  if (report === null) return standing("never");
  if (report.problem !== null) return standing("failed", report.problem);
  const isRunning = report.finished === null && since(report.started) <= LONGEST_RUN_MINUTES * MINUTE;
  if (report.finished === null && !isRunning) return standing("failed", "it was cut off before it finished");
  if (report.lastSuccess === null) return standing(isRunning ? null : "never");
  return standing(since(report.lastSuccess) > OVERDUE ? "overdue" : null);
}

function ago(milliseconds: number): string {
  const hours = Math.round(milliseconds / HOUR);
  if (hours < 1) return "less than an hour ago";
  if (hours < 48) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  return `${Math.floor(hours / 24)} days ago`;
}

/** What the coach tells the runner about the backups reported in `folder`, or null if all is well. It names nothing on the machine. */
export function backupWarning(folder: string, now: Date): string | null {
  const advice = "On the home server, `coach status` says what's wrong.";
  let standing: BackupStanding;
  try {
    standing = backupStanding(readBackupReport(folder), now);
  } catch {
    return `Whether the nightly backup of the Athlete Record works isn't known: its report can't be read. ${advice}`;
  }
  const { wrong, lastGood } = standing;
  if (wrong === null) return null;
  if (wrong === "never") return `No nightly backup of the Athlete Record has been made yet. ${advice}`;
  const what = wrong === "failed" ? "The last nightly backup of the Athlete Record failed." : "The nightly backup of the Athlete Record hasn't run when it should have.";
  return `${what} ${lastGood ? `The last good one was ${lastGood}.` : "There has been no good one yet."} ${advice}`;
}
