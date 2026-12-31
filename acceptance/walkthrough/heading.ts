import type { ScenarioRun } from "../run";
import { VERDICTS } from "./markdown";

/** What comes under the title. */
export function heading({ scenario: { id, moment }, verdict, problem, usage: { models } }: ScenarioRun): string {
  return [
    `${VERDICTS[verdict]} · \`${id}\` · ${moment.weekday} ${moment.date}, ${moment.time} (${moment.timezone})${models.coach ? ` · the coach was ${models.coach}` : ""}`,
    ...(problem === null ? [] : [`**The scenario wasn't played to its end.** ${problem}`]),
  ].join("\n\n");
}
