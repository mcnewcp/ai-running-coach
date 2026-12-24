// restic, as the backup and the restore both run it.
import { spawnSync } from "node:child_process";
import { statSync } from "node:fs";
import { type BackupConfig, Problem, type ServiceConfig } from "./config.ts";

/** What marks this project's snapshots. Only these are pruned and restored: see `ownSnapshot` for one that's named. */
export const TAG = "ai-running-coach";

/** What restic's exit codes mean, from version 0.17. */
const REASONS: Record<number, string> = {
  10: "there's no repository there",
  11: "the repository is locked by another restic",
  12: "the password doesn't open the repository",
};

export function backupOf({ backup, file }: ServiceConfig): BackupConfig {
  if (!backup) throw new Problem(`No backup is configured. Set COACH_BACKUP_REPOSITORY and the settings with it in ${file}.`);
  return backup;
}

/** Fails unless the password is there and the runner's alone. */
export function checkPassword({ passwordFile }: BackupConfig): void {
  const mode = statSync(passwordFile, { throwIfNoEntry: false })?.mode;
  if (mode === undefined) throw new Problem(`There's no password file at ${passwordFile}.`);
  if ((mode & 0o077) !== 0) throw new Problem(`Others on this machine may be able to read the password file. Run: chmod 0600 '${passwordFile}'`);
}

/** The full ID of the snapshot `id` names. Fails unless it's one of the backup's own: restic ignores --tag once it's given an ID. */
export function ownSnapshot(backup: BackupConfig, id: string): string {
  const [found] = (JSON.parse(restic(backup, ["snapshots", "--json", id])) ?? []) as { id: string; tags?: string[] }[];
  if (!found) throw new Problem(`There's no snapshot ${id} in ${backup.repository}.`);
  if (!found.tags?.includes(TAG)) throw new Problem(`Snapshot ${id} isn't one of the backup's own: it hasn't got the tag ${TAG}.`);
  return found.id;
}

/**
 * Runs restic on the repository, and returns what it prints. What else it has to say goes to this process's
 * own error output, which for the nightly backup is the journal.
 */
export function restic({ restic: program, repository, passwordFile }: BackupConfig, args: string[], cwd?: string): string {
  const { error, status, signal, stdout } = spawnSync(program, [...args, "--no-cache", "--quiet"], {
    cwd,
    // Only these, so that no variable of the runner's own points it at another repository.
    env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, RESTIC_REPOSITORY: repository, RESTIC_PASSWORD_FILE: passwordFile },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 64 * 1024 * 1024,
  });
  if (!error && status === 0) return stdout;
  const reason = error?.message ?? (signal ? `stopped by ${signal}` : (REASONS[status!] ?? `exit code ${status}`));
  throw new Problem(`restic ${args[0]} failed: ${reason}.`);
}
