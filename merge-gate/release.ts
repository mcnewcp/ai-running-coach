// Whether the label that releases a pull request still counts: only if it was
// put on after the newest commit became the pull request's, and after the base
// branch last changed. That goes by the times GitHub recorded, and not by the
// event that started the run: events come in any order, and a re-run replays an
// old one.

/** The label that releases a high-tier pull request. Only the product owner puts it on. */
export const RELEASE_LABEL = "owner-approved";

/** What GitHub recorded about a pull request and its branch, with times in milliseconds. */
export type History = {
  /** The pull request's issue events, oldest first. */
  events: { at: number; event: string; label?: string }[];
  /** What happened to its branch, newest first: pushes, and making, deleting and restoring it. The commit is all zeros before the branch was there and after it's gone. */
  activity: { at: number; before: string; after: string }[];
};

/** Whether the label counts, doesn't any more, or GitHub's records don't say. */
export type Release =
  | { state: "counts" }
  | { state: "stale"; because: string }
  | { state: "can't tell"; because: "nothing is shown of the branch" | "something isn't shown yet" | "two times are the same" };

/** What to make of the label, which is on the pull request. */
export function releaseIn(headSha: string, history: History): Release {
  const putOn = labelPutOnAt(history);
  const arrived = newestCommitArrivedAt(headSha, history);
  // GitHub changes the base by itself when that branch is merged and deleted.
  const newBase = history.events.findLast(({ event }) => event === "base_ref_changed" || event === "automatic_base_change_succeeded")?.at;

  if (history.activity.length === 0) return { state: "can't tell", because: "nothing is shown of the branch" };
  if (putOn !== undefined && arrived !== undefined && putOn < arrived) return { state: "stale", because: "the newest commit arrived after it was put on" };
  if (putOn !== undefined && newBase !== undefined && putOn < newBase) return { state: "stale", because: "the base branch changed after it was put on" };
  if (putOn === undefined || arrived === undefined) return { state: "can't tell", because: "something isn't shown yet" };
  // GitHub's times are in whole seconds.
  if (putOn === arrived || putOn === newBase) return { state: "can't tell", because: "two times are the same" };
  return { state: "counts" };
}

function labelPutOnAt({ events }: History): number | undefined {
  const last = events.findLast(({ event, label }) => label === RELEASE_LABEL && (event === "labeled" || event === "unlabeled"));
  return last?.event === "labeled" ? last.at : undefined;
}

/** When the newest commit became the pull request's, if the branch's activity starts with that commit. */
function newestCommitArrivedAt(headSha: string, { events, activity }: History): number | undefined {
  let pushed: number | undefined;
  for (const { at, before, after } of activity) {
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
