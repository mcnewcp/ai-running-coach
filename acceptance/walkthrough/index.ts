// The Walkthrough: one markdown document about an Acceptance Run, for the
// owner. Each part of it is a module of its own, listed here in the order
// they appear.
import type { ScenarioRun } from "../run";
import { brief } from "./brief";
import { changes } from "./changes";
import { conversation } from "./conversation";
import { expectations } from "./expectations";
import { heading } from "./heading";
import { summary } from "./summary";
import { toolCalls } from "./tool-calls";

/** What comes first, about the whole run. */
const OPENING: ((runs: ScenarioRun[]) => string)[] = [
  summary,
];

/** What each scenario's section is made of. */
const PER_SCENARIO: ((run: ScenarioRun) => string)[] = [
  heading,
  brief,
  conversation,
  toolCalls,
  changes,
  expectations,
];

export function walkthrough(runs: ScenarioRun[]): string {
  const parts = ["# Walkthrough", ...OPENING.map((part) => part(runs)), ...runs.flatMap((run) => PER_SCENARIO.map((part) => part(run)))];
  return `${parts.join("\n\n")}\n`;
}
