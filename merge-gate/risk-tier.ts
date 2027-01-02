// A pull request's risk tier, from the files it changes. What the low tier
// covers is in risk-tiers.json, and anything that isn't listed there is high.
// The rules that no list can lift are here.
//
// The merge gate runs this with plain Node and nothing installed, so it only
// imports what Node has.
import { readFileSync } from "node:fs";
import { posix } from "node:path";

/** A file that a pull request changes, in the words of GitHub's API (`filename`, `status` and `previous_filename`). */
export type ChangedFile = {
  path: string;
  status: "added" | "modified" | "removed" | "renamed" | "copied" | "changed" | "unchanged";
  /** Where a renamed file was. */
  previousPath?: string;
};

export type RiskTier = {
  tier: "low" | "high";
  /** The files that set the tier, and why: those that are high, or every file if none is. */
  setBy: { path: string; because: string }[];
};

/** The low tier's path patterns, by what they cover. `*` and `**` don't match a name that starts with a dot. */
export type LowTier = Record<string, string[]>;

export const TIERS_FILE = "merge-gate/risk-tiers.json";

/** Where a file is low only if it's new: a changed one may expect less of the coach than the owner approved. */
const LOW_ONLY_IF_NEW = ["acceptance/scenarios/**", "acceptance/starting-points/**"];

const { low: LOW } = JSON.parse(readFileSync(new URL("risk-tiers.json", import.meta.url), "utf8")) as { low: LowTier };

/** The tier of a pull request that changes `files`: that of its riskiest one. With no files there's nothing to call low, so it's high. */
export function riskTier(files: ChangedFile[], low: LowTier = LOW): RiskTier {
  const sorted = files.map((file) => ({ path: file.path, ...tierOf(file, low) }));
  const tier = sorted.length > 0 && sorted.every((file) => file.tier === "low") ? "low" : "high";
  return { tier, setBy: sorted.filter((file) => file.tier === tier).map(({ path, because }) => ({ path, because })) };
}

function tierOf({ path, status, previousPath }: ChangedFile, low: LowTier): { tier: RiskTier["tier"]; because: string } {
  const high = (because: string) => ({ tier: "high" as const, because });
  if (status === "removed") return high("deleted");
  if (status === "renamed") return high(`renamed from ${previousPath}`);
  if (status !== "added" && status !== "modified") return high(`neither added nor modified, but ${status}`);
  if (path === TIERS_FILE) return high("defines the risk tiers");
  if (status !== "added" && matches(path, LOW_ONLY_IF_NEW)) return high("only a new Acceptance Scenario or starting point is low");
  const covered = Object.entries(low).find(([, patterns]) => matches(path, patterns));
  return covered ? { tier: "low", because: covered[0] } : high("not listed as low");
}

const matches = (path: string, patterns: string[]) => patterns.some((pattern) => posix.matchesGlob(path, pattern));
