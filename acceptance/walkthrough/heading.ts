import type { ScenarioRun } from "../run";
import { code, oneLine, VERDICTS } from "./markdown";

/** What comes under the title. */
export function heading({ scenario: { id, moment }, verdict, problem, usage: { models } }: ScenarioRun): string {
  return [
    `${VERDICTS[verdict]} · ${code(id)} · ${moment.weekday} ${moment.date}, ${moment.time} (${moment.timezone})${models.coach ? ` · the coach was ${oneLine(models.coach)}` : ""}`,
    ...(problem === null ? [] : [`**The scenario wasn't played to its end.** ${oneLine(problem)}`]),
  ].join("\n\n");
}
