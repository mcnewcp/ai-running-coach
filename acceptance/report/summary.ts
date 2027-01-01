import type { ScenarioRun } from "../run";
import { list, VERDICTS } from "./markdown";

/** A line per scenario, for the terminal. */
export const summary = (runs: ScenarioRun[]): string => list(runs.map(({ scenario, verdict }) => `${VERDICTS[verdict]}: ${scenario.name}`));
