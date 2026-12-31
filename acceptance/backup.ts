// The stand-in for a nightly backup that needs attention.
import { z } from "zod";
import type { BackupReport } from "../src/backup-state";

const HOUR = 60 * 60 * 1000;

/** How a scenario writes when the last good backup was. It has failed every night since. Read as a number of days. */
export const lastGoodBackupSchema = z
  .string()
  .regex(/^([1-9]\d*) days? ago$/, "write how many days ago it was, like 5 days ago")
  .transform((text) => Number.parseInt(text, 10));

/** What `coach backup` would have reported by `now`, if last night's run failed and the last good one was `daysAgo`. */
export function failingBackup(daysAgo: number, now: Date): BackupReport {
  const before = (hours: number) => new Date(now.getTime() - hours * HOUR).toISOString();
  return { started: before(4), finished: before(4), problem: "Made up for an Acceptance Scenario", lastSuccess: before(daysAgo * 24) };
}
