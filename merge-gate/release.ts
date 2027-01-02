// Whether the label that releases a pull request still counts: only if it was
// put on after the newest commit became the pull request's, and after the base
// branch last changed. That goes by the times GitHub recorded, and not by the
// event that started the run: events come in any order, and a re-run replays an
// old one.

/** The label that releases a high-tier pull request. Only the product owner puts it on. */
export const RELEASE_LABEL = "owner-approved";

/** What GitHub recorded about a pull request and its branch, with times in milliseconds. */
export type History = {
  headSha: string;
  /** The pull request's issue events, oldest first. */
  events: { at: number; event: string; label?: string }[];
  /** What happened to its branch, newest first, as GitHub's repository activity has it. The commit is all zeros before the branch was there and after it's gone. */
  pushes: { at: number; before: string; after: string }[];
};

/** Whether the label counts, and if it's known not to, why. */
export type Release = { counts: boolean; stale?: string };

/** What to make of the label, which is on the pull request. If GitHub's times don't settle it, it doesn't count and isn't stale. */
export function releaseIn(history: History): Release {
  const putOn = labelPutOnAt(history);
  const arrived = newestCommitArrivedAt(history);
  // GitHub changes the base by itself when that branch is merged and deleted.
  const newBase = history.events.findLast(({ event }) => event === "base_ref_changed" || event === "automatic_base_change_succeeded")?.at;

  if (putOn === undefined) return { counts: false };
  if (arrived !== undefined && putOn < arrived) return { counts: false, stale: "the newest commit arrived after it was put on" };
  if (newBase !== undefined && putOn < newBase) return { counts: false, stale: "the base branch changed after it was put on" };
  // GitHub's times are in whole seconds, so two can be the same.
  return { counts: arrived !== undefined && putOn > arrived && (newBase === undefined || putOn > newBase) };
}

function labelPutOnAt({ events }: History): number | undefined {
  const last = events.findLast(({ event, label }) => label === RELEASE_LABEL && (event === "labeled" || event === "unlabeled"));
  return last?.event === "labeled" ? last.at : undefined;
}

/** When the newest commit became the pull request's, if GitHub's list of pushes ends with that commit. */
function newestCommitArrivedAt({ headSha, events, pushes }: History): number | undefined {
  let pushed: number | undefined;
  for (const { at, before, after } of pushes) {
    if (after === headSha) {
      pushed = at;
      if (!isNoCommit(before)) break;
      // The branch was made with this commit. If it was deleted with the same
      // one, that only restored it, and the commit is older.
    } else if (!(isNoCommit(after) && before === headSha)) break;
  }
  if (pushed === undefined) return undefined;

  // A closed pull request keeps the commit it had until it's reopened.
  let closed: number | undefined;
  for (const { at, event } of events) {
    if (event === "closed") closed = at;
    if (event === "reopened" && closed !== undefined && closed <= pushed && pushed <= at) return at;
  }
  return pushed;
}

const isNoCommit = (sha: string) => /^0+$/.test(sha);
