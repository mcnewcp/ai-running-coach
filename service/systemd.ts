// What `coach` asks systemd, and nothing it changes: that takes the runner's sudo.
import { spawnSync } from "node:child_process";
import { Problem } from "./config.ts";

/** The unit's name. */
export const UNIT = "ai-running-coach.service";
/** The nightly backup's units: the job, and the timer that starts it. */
export const BACKUP_UNIT = "ai-running-coach-backup.service";
export const BACKUP_TIMER = "ai-running-coach-backup.timer";

/** What systemd says about `unit`. A property it doesn't report is empty. */
export function unitState<Name extends string>(unit: string, ...names: Name[]): Record<Name, string> {
  const properties = names.map((name) => `--property=${name}`);
  const { error, status, stdout, stderr } = spawnSync("systemctl", ["show", "--timestamp=unix", ...properties, "--", unit], {
    encoding: "utf8",
  });
  if (error || status !== 0) throw new Problem(`systemd couldn't be asked about ${unit}: ${error?.message ?? stderr.trim()}`);
  const values = new Map(stdout.split("\n").map((line) => [line.split("=", 1)[0]!, line.slice(line.indexOf("=") + 1)]));
  return Object.fromEntries(names.map((name) => [name, values.get(name) ?? ""])) as Record<Name, string>;
}
