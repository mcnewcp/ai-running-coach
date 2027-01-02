// What the Merge Gate decides about a pull request: whether its check passes,
// whether the label that released it comes off, and what the check says.
import { type History, type Release, RELEASE_LABEL, releaseIn } from "./release.ts";
import { type ChangedFile, lineFor, type RiskTier, riskTier } from "./risk-tier.ts";

/** How many files GitHub lists for a pull request at most. */
export const MOST_FILES_LISTED = 3000;

/** The branch whose pull requests the gate decides about. */
const BASE = "main";

/** What the pull request is now, which may be later than the event that started the run. */
export type PullRequest = History & {
  headSha: string;
  /** The branch it goes to. */
  base: string;
  fromFork: boolean;
  files: ChangedFile[];
  /** How many files the pull request itself says it changes. */
  fileCount: number;
  labels: string[];
};

export type Decision = {
  passes: boolean;
  takeLabelOff: boolean;
  /** Whether GitHub may only be late to show something, and the answer another one if it's asked again. */
  readAgain: boolean;
  summary: string;
};

/** What the check on the commit `checkedSha` says. */
export function decide(checkedSha: string, pullRequest: PullRequest): Decision {
  const { tier, lines } = assess(pullRequest);

  // The newer commit has a run of its own, which decides about it and the label.
  if (pullRequest.headSha !== checkedSha) {
    return { passes: false, takeLabelOff: false, readAgain: false, summary: summaryOf(tier, lines, "This check is for an old commit. The pull request has a newer commit, with a check of its own.") };
  }
  // The label is for what would be merged into main. Going back there ends it.
  if (pullRequest.base !== BASE) {
    return { passes: false, takeLabelOff: false, readAgain: false, summary: summaryOf(tier, lines, `This check is only for pull requests to \`${BASE}\`, and this one doesn't go to \`${BASE}\` any more.`) };
  }

  const release = pullRequest.labels.includes(RELEASE_LABEL) ? releaseIn(pullRequest.headSha, pullRequest) : undefined;
  const passes = tier === "low" || release?.state === "counts";
  const takeLabelOff = release?.state === "stale";
  const note = takeLabelOff ? `The gate took the label \`${RELEASE_LABEL}\` off: ${release.because}.` : undefined;
  const readAgain = release?.state === "can't tell" && release.because !== "two times are the same";
  return { passes, takeLabelOff, readAgain, summary: summaryOf(tier, lines, ...verdictOn(tier, release, checkedSha), note) };
}

function verdictOn(tier: RiskTier, release: Release | undefined, sha: string): string[] {
  if (tier === "low") return ["It merges without the product owner once its other checks pass."];
  if (release?.state === "counts") return [`Released: the product owner put the label \`${RELEASE_LABEL}\` on it, at commit \`${sha.slice(0, 7)}\`.`];
  const held = `Held for the product owner, who releases it by putting the label \`${RELEASE_LABEL}\` on it. Nobody else puts it on.`;
  if (release?.state !== "can't tell") return [held];
  if (release.because === "nothing is shown of the branch") {
    return [`This pull request can't be released: GitHub doesn't show when its commits arrived, so the label \`${RELEASE_LABEL}\` never counts. Instead, the product owner can push its commits to a branch in this repo and open a new pull request.`];
  }
  return [held, "It carries the label, but the gate can't tell whether that was put on after the newest commit arrived and the base branch last changed. To release it, the product owner takes the label off and puts it on again. Nobody else does."];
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
