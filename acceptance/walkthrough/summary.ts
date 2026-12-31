import type { ScenarioRun } from "../run";
import { list, VERDICTS } from "./markdown";

/** A line per scenario, to stop reading at when they all passed. */
export const summary = (runs: ScenarioRun[]): string => list(runs.map(({ scenario, verdict }) => `${VERDICTS[verdict]}: ${scenario.name}`));
