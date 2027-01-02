// What the Merge Gate decides about a pull request: whether its check passes,
// whether the label that released it comes off, and what the check says.
import { type History, RELEASE_LABEL, releaseIn } from "./release.ts";
import { type ChangedFile, lineFor, type RiskTier, riskTier } from "./risk-tier.ts";

/** How many files GitHub lists for a pull request at most. */
export const MOST_FILES_LISTED = 3000;

/** What the pull request is now, which may be later than the event that started the run. */
export type PullRequest = History & {
  fromFork: boolean;
  files: ChangedFile[];
  /** How many files the pull request itself says it changes. */
  fileCount: number;
  labels: string[];
};

export type Decision = { passes: boolean; takeLabelOff: boolean; summary: string };

/** What the check on the commit `checkedSha` says. */
export function decide(checkedSha: string, pullRequest: PullRequest): Decision {
  const { tier, lines } = assess(pullRequest);

  // The newer commit has a run of its own, which decides about it and the label.
  if (pullRequest.headSha !== checkedSha) {
    return { passes: false, takeLabelOff: false, summary: summaryOf(tier, lines, "This check is for an old commit. The pull request has a newer commit, with a check of its own.") };
  }

  const release = pullRequest.labels.includes(RELEASE_LABEL) ? releaseIn(pullRequest) : undefined;
  const passes = tier === "low" || release?.counts === true;
  const verdict =
    tier === "low"
      ? "It merges without the product owner once its other checks pass."
      : passes
        ? `Released: the product owner put the label \`${RELEASE_LABEL}\` on it.`
        : `Held for the product owner, who releases it by putting the label \`${RELEASE_LABEL}\` on it. Nobody else puts it on.`;
  const note = release?.stale
    ? `The gate took the label \`${RELEASE_LABEL}\` off: ${release.stale}.`
    : !passes && release
      ? "It carries the label, but the gate can't tell whether that was put on after the newest commit arrived and the base branch last changed. If it was, take it off and put it on again."
      : undefined;
  return { passes, takeLabelOff: release?.stale !== undefined, summary: summaryOf(tier, lines, verdict, note) };
}

/** The tier, with the rules that go by the pull request rather than by its files, and what set it. */
function assess({ files, fileCount, fromFork }: PullRequest): { tier: RiskTier; lines: string[] } {
  const byFiles = riskTier(files);
  const high = [
    ...(fromFork ? ["the pull request is from a fork"] : []),
    ...(files.length !== fileCount || files.length >= MOST_FILES_LISTED ? ["GitHub didn't list every file it changes"] : []),
    ...(files.length === 0 ? ["GitHub listed no changed files"] : []),
  ];
  const tier = high.length > 0 ? "high" : byFiles.tier;
  const setBy = byFiles.tier === tier ? byFiles.setBy : [];
  return { tier, lines: [...high, ...setBy.map(lineFor)] };
}

// What set the tier is in a code block, on a line each, so that no file's name
// is read as Markdown.
const summaryOf = (tier: RiskTier, lines: string[], ...verdict: (string | undefined)[]) =>
  [`## Risk Tier: ${tier}`, ...verdict.filter((line) => line !== undefined), "Set by:", ["```text", ...lines.map((line) => `- ${line}`), "```"].join("\n")].join("\n\n") + "\n";
