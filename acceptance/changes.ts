// Which scenario files a branch changed, so that a scenario can't be loosened
// unseen.
import { git } from "./git";

export type ScenarioChange = {
  change: "Added" | "Changed" | "Removed";
  /** From the root of the repo. */
  path: string;
  diff: string;
};

/** The changes since the commit where the branch left the main one, or why they can't be told. */
export type ScenarioChanges = { since: string; files: ScenarioChange[] } | { unknown: string };

/** The remote's comes first, because a local one can have the branch's work already. */
const MAIN = ["refs/remotes/origin/main", "refs/heads/main"];

/** The files a scenario is made of. */
const FILES = [":(glob)acceptance/scenarios/*.yaml", ":(glob)acceptance/starting-points/*.yaml"];

/** The same diff whatever git's configuration is, or a `.gitattributes` on the branch says of the files. A renamed file is one removed and one added, so that all of it shows. */
const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--text", "--no-color", "--no-renames", "--no-relative", "--src-prefix=a/", "--dst-prefix=b/"];

/** What the branch checked out in `checkout` changed in the scenario files, committed or not. */
export function scenarioChanges(checkout: string): ScenarioChanges {
  const main = MAIN.find((ref) => git(checkout, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]) !== null);
  if (!main) return { unknown: "this checkout has no `main` branch to compare with, neither the remote's nor its own" };
  const since = git(checkout, ["merge-base", main, "HEAD"])?.trim();
  if (!since) return { unknown: "what's checked out has no commit in common with `main`, as far as this checkout goes back" };

  const changed = git(checkout, [...DIFF, "--name-status", "-z", since, "--", ...FILES]);
  // Also those git ignores: a run plays them all the same.
  const untracked = git(checkout, ["ls-files", "--others", "-z", "--", ...FILES]);
  if (changed === null || untracked === null) return { unknown: "git couldn't compare this checkout with `main`" };

  const files: ScenarioChange[] = [];
  const add = (change: ScenarioChange["change"], path: string, diff: string | null) =>
    files.push({ change, path, diff: diff?.trimEnd() ?? "git couldn't show the diff." });
  const parts = changed.split("\0");
  for (let at = 0; at + 1 < parts.length; at += 2) {
    const [status, path] = [parts[at]!, parts[at + 1]!];
    const change = status === "A" ? "Added" : status === "D" ? "Removed" : "Changed";
    add(change, path, git(checkout, [...DIFF, since, "--", `:(literal)${path}`]));
  }
  for (const path of untracked.split("\0").filter(Boolean)) {
    // It exits with 1 because the two differ.
    add("Added", path, git(checkout, [...DIFF, "--no-index", "--", "/dev/null", path], [0, 1]));
  }
  return { since, files: files.sort((a, b) => (a.path < b.path ? -1 : 1)) };
}
