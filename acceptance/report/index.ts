// The Acceptance Report: one markdown document about the Acceptance Runs made on a
// commit, for the agents that verify and fix the work: all that happened, with
// the evidence. The owner reads the Walkthrough (../walkthrough). Each part of it is a module of its own, listed here in the order
// they appear.
import type { ScenarioChanges } from "../changes";
import type { KeptRun } from "../kept";
import type { ScenarioRun } from "../run";
import { brief } from "./brief";
import { changedScenarios } from "./changed-scenarios";
import { changes } from "./changes";
import { conversation } from "./conversation";
import { expectations } from "./expectations";
import { heading } from "./heading";
import { oneLine } from "./markdown";
import { withoutPrivate } from "./private";
import { setup } from "./setup";
import { table } from "./table";
import { toolCalls } from "./tool-calls";

/** The branch the runs were made on. */
export type Branch = {
  /** Null if what's checked out isn't a commit. */
  commit: string | null;
  changes: ScenarioChanges;
};

/** A run as it was just played, or as it was kept. */
export type AnyRun = ScenarioRun | KeptRun;

/** A run with the title it goes by, which tells it from others of the same scenario. */
export type TitledRun = { title: string; run: AnyRun };

export const UNTOLD: Branch = { commit: null, changes: { unknown: "nobody looked at the branch when this was written" } };

const UNCOMMITTED = "**⚠️ Played with changes that aren't in the commit, so this Acceptance Run doesn't speak for it.**";

/** What comes first, about all the runs and the branch. */
const OPENING: ((runs: TitledRun[], branch: Branch) => string)[] = [
  changedScenarios,
  table,
];

/** What each scenario's section is made of, under its title. */
const PER_SCENARIO: ((run: ScenarioRun) => string)[] = [
  heading,
  setup,
  brief,
  conversation,
  toolCalls,
  changes,
  expectations,
];

/** What the Acceptance Report says of one run. */
export const section = (run: ScenarioRun): string => PER_SCENARIO.map((part) => part(run)).join("\n\n");

/** All of `runs`, which are in the order they were made. The runs of one scenario come together. */
export function report(runs: AnyRun[], branch: Branch = UNTOLD): string {
  const titled = titles(runs);
  const sections = titled.flatMap(({ title, run }) => [
    `## ${title}`,
    ...("section" in run ? [...(run.uncommitted ? [UNCOMMITTED] : []), run.section] : [section(run)]),
  ]);
  return withoutPrivate(`${["# Acceptance Report", ...OPENING.map((part) => part(titled, branch)), ...sections].join("\n\n")}\n`);
}

function titles(runs: AnyRun[]): TitledRun[] {
  const byScenario = Map.groupBy(runs, ({ scenario }) => scenario.id);
  return [...byScenario.values()].flatMap((same) =>
    same.map((run, index) => ({ title: `${oneLine(run.scenario.name)}${same.length > 1 ? ` (Acceptance Run ${index + 1} of ${same.length})` : ""}`, run })),
  );
}
