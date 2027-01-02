// A pull request's Risk Tier, from the files it changes. What the low tier
// covers is in risk-tiers.json, and anything that isn't listed there is high.
// The rules that no list can lift are here.
//
// The Merge Gate runs this with plain Node and nothing installed, so it only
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

export type RiskTier = "low" | "high";

/** A file and why it has its tier. */
export type Reason = { path: string; because: string };

export type Assessment = {
  tier: RiskTier;
  /** The files that set the tier, and why: those that are high, or every file if none is. */
  setBy: Reason[];
};

/** The low tier's path patterns, by what they cover. `*` and `**` don't match a name that starts with a dot. */
export type LowTier = Record<string, string[]>;

export const TIERS_FILE = "merge-gate/risk-tiers.json";

/** Where a file is low only if it's new: a changed one may expect less of the coach than the owner approved. */
const LOW_ONLY_IF_NEW = ["acceptance/scenarios/**", "acceptance/starting-points/**"];

const LOW = lowTierIn(readFileSync(new URL("risk-tiers.json", import.meta.url), "utf8"));

/** The tier of a pull request that changes `files`: that of its riskiest one. With no files there's nothing to call low, so it's high. */
export function riskTier(files: ChangedFile[], low: LowTier = LOW): Assessment {
  const assessed = files.map((file) => ({ path: file.path, ...tierOf(file, low) }));
  const tier = assessed.length > 0 && assessed.every((file) => file.tier === "low") ? "low" : "high";
  return { tier, setBy: assessed.filter((file) => file.tier === tier).map(({ path, because }) => ({ path, because })) };
}

/** The low tier in the text of a tiers file. */
export function lowTierIn(tiersFile: string): LowTier {
  return (JSON.parse(tiersFile) as { low: LowTier }).low;
}

/** A file and why it has its tier, on one line whatever the file's name is: what could break the line, or hide part of it, is spelled out. */
export const lineFor = ({ path, because }: Reason) =>
  `${path}: ${because}`.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (character) => `\\u{${character.codePointAt(0)!.toString(16)}}`);

function tierOf({ path, status, previousPath }: ChangedFile, low: LowTier): { tier: RiskTier; because: string } {
  const high = (because: string) => ({ tier: "high" as const, because });
  if (status === "removed") return high("deleted");
  if (status === "renamed") return high(`renamed from ${previousPath}`);
  if (status !== "added" && status !== "modified") return high(`neither added nor modified, but ${status}`);
  if (path === TIERS_FILE) return high("defines the Risk Tiers");
  if (posix.basename(path) === "CLAUDE.md") return high("instructions that Claude Code follows");
  if (status !== "added" && matches(path, LOW_ONLY_IF_NEW)) return high("only a new Acceptance Scenario or starting point is low");
  const covered = Object.entries(low).find(([, patterns]) => matches(path, patterns));
  return covered ? { tier: "low", because: covered[0] } : high("not listed as low");
}

const matches = (path: string, patterns: string[]) => patterns.some((pattern) => posix.matchesGlob(path, pattern));
