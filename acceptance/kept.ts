// The runs made on a commit. They're all kept, so that a scenario that passes
// one time in three shows up as that (README, "Every Acceptance Run is kept").
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "./git";
import type { ScenarioRun } from "./run";
import { oddities } from "./setup";
import { section } from "./walkthrough";

/** What's kept of a run: what the Walkthrough says of it. */
export type KeptRun = Pick<ScenarioRun, "verdict"> & {
  scenario: { id: string; name: string };
  /** Null if the run was killed, or is still going. */
  usage: ScenarioRun["usage"] | null;
  /** Whether the files it was played with weren't just as in the commit. */
  uncommitted: boolean;
  /** What was out of the ordinary in how it was played (setup.ts). */
  oddities: string[];
  /** Its section of the Walkthrough, written when it was played: later code may not read an earlier run. */
  section: string;
};

export type KeptRuns = {
  /** The commit that's checked out, or null if there's none. */
  commit: string | null;
  /** Keeps a run that has just begun, as one that never ended until the function this returns is given what came of it. */
  begin(run: ScenarioRun): (run: ScenarioRun) => void;
  /** Every run made on the commit, in the order they were begun. */
  all(): KeptRun[];
};

/**
 * The runs made on the commit that's checked out in `checkout`, in this
 * worktree or another. Call it before reading anything that's played: a run
 * that's begun later is marked if the checkout had changes by now.
 */
export function keptRuns(checkout: string): KeptRuns {
  const commit = commitOf(checkout);
  // Outside the tracked files, shared by the worktrees, and still there when one of them is removed.
  const shared = git(checkout, ["rev-parse", "--path-format=absolute", "--git-common-dir"])?.trim();
  const folder = join(shared ? join(shared, "acceptance-runs") : join(checkout, ".scratch/acceptance/runs"), commit ?? "no-commit");
  const asCommitted = () => commit !== null && commitOf(checkout) === commit && git(checkout, ["status", "--porcelain", "--untracked-files=normal"]) === "";
  const committedAtFirst = asCommitted();

  return {
    commit,
    begin(begun) {
      mkdirSync(folder, { recursive: true });
      const file = join(folder, `${new Date().toISOString().replaceAll(":", "-")}-${randomUUID()}.json`);
      const committed = committedAtFirst && asCommitted();
      const keep = (run: ScenarioRun, usage: KeptRun["usage"], uncommitted: boolean) => {
        const { id, name } = run.scenario;
        const kept: KeptRun = { scenario: { id, name }, verdict: run.verdict, usage, uncommitted, oddities: oddities(run.setup), section: section(run) };
        // In one go, for whoever reads the folder meanwhile.
        writeFileSync(`${file}.part`, JSON.stringify(kept, null, 2));
        renameSync(`${file}.part`, file);
      };
      keep({ ...begun, verdict: "failed", problem: "The Acceptance Run was killed, or is still going. What happened in it isn't here." }, null, !committed);
      return (run) => keep(run, run.usage, !committed || !asCommitted());
    },
    all: () =>
      readdirSync(folder)
        .filter((name) => name.endsWith(".json"))
        .sort()
        .map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")) as KeptRun),
  };
}

const commitOf = (checkout: string): string | null => git(checkout, ["rev-parse", "--verify", "--quiet", "HEAD"])?.trim() ?? null;
