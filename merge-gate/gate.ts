// What the merge gate decides about a pull request: whether its check passes,
// whether the label that released it comes off, and what the check says.
import { type ChangedFile, riskTier } from "./risk-tier.ts";

/** The label that releases a high-tier pull request. Only the product owner puts it on. */
export const RELEASE_LABEL = "owner-approved";

/** How many files GitHub lists for a pull request at most. */
export const MOST_FILES_LISTED = 3000;

/** What happened to the pull request, in the words of GitHub's `pull_request_target` event. */
export type Event = {
  action: string;
  /** The label that was put on or taken off. */
  label?: string;
  /** Whether an edit changed the base branch. */
  baseChanged?: boolean;
  /** The commit it happened on, which is the one the check is for. */
  headSha: string;
};

/** What the pull request is now, which may be later than the event. */
export type PullRequest = {
  headSha: string;
  fromFork: boolean;
  files: ChangedFile[];
  /** How many files the pull request itself says it changes. */
  fileCount: number;
  labels: string[];
  /** Whether the gate has passed on the event's commit before. */
  passedBefore: boolean;
};

export type Decision = { passes: boolean; takeLabelOff: boolean; summary: string };

export function decide(event: Event, pullRequest: PullRequest): Decision {
  const { tier, lines } = sorted(pullRequest);

  // The newer commit has a run of its own, which decides about it and the label.
  if (pullRequest.headSha !== event.headSha) {
    return { passes: false, takeLabelOff: false, summary: summaryOf(tier, lines, "This check is for an old commit. The pull request has a newer commit, with a check of its own.") };
  }

  const labelled = pullRequest.labels.includes(RELEASE_LABEL);
  const stale = labelled ? staleBecause(event, pullRequest) : undefined;
  const passes = tier === "low" || (labelled && !stale);
  const verdict =
    tier === "low"
      ? "It merges without the product owner once its other checks pass."
      : passes
        ? `Released: the product owner put the label \`${RELEASE_LABEL}\` on it.`
        : `Held for the product owner, who releases it by putting the label \`${RELEASE_LABEL}\` on it. Nobody else puts it on.`;
  const takenOff = stale && `The gate took the label \`${RELEASE_LABEL}\` off: ${stale}.`;
  return { passes, takeLabelOff: stale !== undefined, summary: summaryOf(tier, lines, verdict, takenOff) };
}

/** Why the label no longer says that the product owner released what would be merged, if it doesn't. */
function staleBecause(event: Event, { passedBefore }: PullRequest): string | undefined {
  if (event.action === "synchronize") return "a new commit was pushed";
  if (event.baseChanged) return "the base branch changed";
  // GitHub doesn't promise to run the gate for events in their order, and a
  // push to a closed pull request doesn't run it at all. So the label counts
  // only for a commit that it was put on.
  const putOnThisCommit = event.action === "opened" || (event.action === "labeled" && event.label === RELEASE_LABEL);
  return putOnThisCommit || passedBefore ? undefined : "it was put on an earlier commit";
}

/** The tier, with the rules that go by the pull request rather than by its files, and what set it. */
function sorted({ files, fileCount, fromFork }: PullRequest): { tier: "low" | "high"; lines: string[] } {
  const byFiles = riskTier(files);
  const high = [
    ...(fromFork ? ["the pull request is from a fork"] : []),
    ...(files.length !== fileCount || files.length >= MOST_FILES_LISTED ? ["GitHub didn't list every file it changes"] : []),
    ...(files.length === 0 ? ["GitHub listed no changed files"] : []),
  ];
  const tier = high.length > 0 ? "high" : byFiles.tier;
  const setBy = byFiles.tier === tier ? byFiles.setBy : [];
  return { tier, lines: [...high, ...setBy.map(({ path, because }) => `${path}: ${because}`)] };
}

// What set the tier is in a code block, on a line each, so that no file's name
// is read as Markdown.
const summaryOf = (tier: string, lines: string[], ...verdict: (string | undefined)[]) =>
  [`## Risk Tier: ${tier}`, ...verdict.filter((line) => line !== undefined), "Set by:", ["```text", ...lines.map((line) => `- ${printable(line)}`), "```"].join("\n")].join("\n\n") + "\n";

/** `text` with everything that could break the line, or hide part of it, spelled out. */
const printable = (text: string) => text.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (character) => `\\u{${character.codePointAt(0)!.toString(16)}}`);
