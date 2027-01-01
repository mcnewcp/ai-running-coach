import { spawnSync } from "node:child_process";

/**
 * What a git command prints when it's run in `folder`, or null if it fails.
 * What it says about a failure is dropped: it can have the machine's paths,
 * and an Acceptance Report is public. `fine` are the exit codes that aren't failures.
 */
export function git(folder: string, args: string[], fine = [0]): string | null {
  // Without optional locks it's never in the way of somebody else's git command.
  const { status, stdout } = spawnSync("git", ["--no-optional-locks", ...args], { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: Infinity });
  return status !== null && fine.includes(status) ? stdout : null;
}
