// The runs made on a commit. They're all kept, so that a scenario that passes
// one time in three shows up as that (README, "Every run is kept").
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "./git";
import type { ScenarioRun } from "./run";
import type { Scenario } from "./scenario";
import { section } from "./walkthrough";

/** What's kept of a run: what the Walkthrough says of it. */
export type KeptRun = Pick<ScenarioRun, "verdict"> & {
  scenario: { id: string; name: string };
  /** Null if the run was cut off. */
  usage: ScenarioRun["usage"] | null;
  /** Whether the files it was played with weren't just as in the commit. */
  uncommitted: boolean;
  /** Its section of the Walkthrough, written when it was played: later code may not read an earlier run. */
  section: string;
};

export type KeptRuns = {
  /** The commit that's checked out, or null if there's none. */
  commit: string | null;
  /** Keeps a run that's about to be played, as cut off until the function this returns is given what came of it. */
  begin(scenario: Scenario): (run: ScenarioRun) => void;
  /** Every run made on the commit, in the order they were begun. */
  all(): KeptRun[];
};

/** The runs made on the commit that's checked out in `checkout`, in this worktree or another. */
export function keptRuns(checkout: string): KeptRuns {
  const commit = commitOf(checkout);
  // Outside the tracked files, shared by the worktrees, and still there when one of them is removed.
  const shared = git(checkout, ["rev-parse", "--path-format=absolute", "--git-common-dir"])?.trim();
  const folder = join(shared ? join(shared, "acceptance-runs") : join(checkout, ".scratch/acceptance/runs"), commit ?? "no-commit");
  const asCommitted = () => commit !== null && commitOf(checkout) === commit && git(checkout, ["status", "--porcelain", "--untracked-files=normal"]) === "";

  return {
    commit,
    begin(scenario) {
      mkdirSync(folder, { recursive: true });
      const file = join(folder, `${new Date().toISOString().replaceAll(":", "-")}-${randomUUID()}.json`);
      const committed = asCommitted();
      const keep = (run: Pick<KeptRun, "verdict" | "usage" | "uncommitted" | "section">) => {
        const kept: KeptRun = { scenario: { id: scenario.id, name: scenario.name }, ...run };
        // In one go, for whoever reads the folder meanwhile.
        writeFileSync(`${file}.part`, JSON.stringify(kept, null, 2));
        renameSync(`${file}.part`, file);
      };
      keep({ verdict: "failed", usage: null, uncommitted: !committed, section: "The run was cut off, or is still going." });
      return (run) => keep({ verdict: run.verdict, usage: run.usage, uncommitted: !committed || !asCommitted(), section: section(run) });
    },
    all: () =>
      readdirSync(folder)
        .filter((name) => name.endsWith(".json"))
        .sort()
        .map((name) => JSON.parse(readFileSync(join(folder, name), "utf8")) as KeptRun),
  };
}

const commitOf = (checkout: string): string | null => git(checkout, ["rev-parse", "--verify", "--quiet", "HEAD"])?.trim() ?? null;
