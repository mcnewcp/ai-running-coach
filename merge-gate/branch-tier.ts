// `npm run risk-tier`: the Risk Tier that a pull request from this branch would
// have, and the files that set it. It goes by the commits since the branch left
// `origin/main` and by the tiers file there, as the merge gate does. It changes
// nothing and decides nothing: on a pull request, the gate has the last word.
import { execFileSync } from "node:child_process";
import { type ChangedFile, type LowTier, riskTier } from "./risk-tier.ts";

const MAIN = "origin/main";
const TIERS_FILE = "merge-gate/risk-tiers.json";

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8", maxBuffer: Infinity });

const STATUS: Record<string, ChangedFile["status"]> = { A: "added", M: "modified", D: "removed", R: "renamed", T: "changed" };

/** The files the branch's commits change, as GitHub lists those of a pull request. */
function changedFiles(): ChangedFile[] {
  const fields = git("diff", "--name-status", "--find-renames", "-z", `${MAIN}...HEAD`).split("\0");
  const files: ChangedFile[] = [];
  while (fields[0]) {
    // A rename comes with how alike the two files are, as in R100, and with both paths.
    const status = STATUS[fields.shift()![0]!]!;
    const previousPath = status === "renamed" ? fields.shift() : undefined;
    files.push({ path: fields.shift()!, status, previousPath });
  }
  return files;
}

/** The low tier as it is on `main`, or nothing if `main` has no tiers file yet. */
function lowOnMain(): LowTier | undefined {
  if (git("ls-tree", "--full-tree", MAIN, TIERS_FILE) === "") return undefined;
  return (JSON.parse(git("show", `${MAIN}:${TIERS_FILE}`)) as { low: LowTier }).low;
}

const { tier, setBy } = riskTier(changedFiles(), lowOnMain());
console.log([`Risk Tier: ${tier}`, ...setBy.map(({ path, because }) => `- ${path}: ${because}`)].join("\n"));
