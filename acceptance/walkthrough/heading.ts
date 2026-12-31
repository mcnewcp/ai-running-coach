import type { ScenarioRun } from "../run";
import { VERDICTS } from "./markdown";

export function heading({ scenario: { id, name, moment }, verdict, problem }: ScenarioRun): string {
  return [
    `## ${name}`,
    `${VERDICTS[verdict]} · \`${id}\` · ${moment.weekday} ${moment.date}, ${moment.time} (${moment.timezone})`,
    ...(problem === null ? [] : [`**The scenario wasn't played to its end.** ${problem}`]),
  ].join("\n\n");
}
