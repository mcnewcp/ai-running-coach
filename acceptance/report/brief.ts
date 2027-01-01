import type { ScenarioRun } from "../run";
import { code, field, list, oneLine } from "./markdown";

/** Where the runner stands, and what the simulated runner was given to go by. */
export function brief({ scenario: { standing, lastGoodBackup, edits, brief } }: ScenarioRun): string {
  const items = (title: string, all: string[]) => (all.length === 0 ? [] : [`**${title}:**`, list(all.map(oneLine))]);
  return [
    "### The runner's brief",
    field("Where they stand", standing),
    ...(lastGoodBackup === null ? [] : [`**The nightly backup:** it has failed since the last good one, ${lastGoodBackup} ${lastGoodBackup === 1 ? "day" : "days"} ago.`]),
    field("Who they are", brief.is),
    field("What they want", brief.wants),
    ...items("What they know", brief.knows),
    ...items("What they say only when asked", brief.saysOnlyWhenAsked),
    ...items("What they edit in Obsidian", edits.map(({ document, when, line }) => `${code(document)}, when ${when}. They add the line: ${line}`)),
    field("They're done when", brief.isDoneWhen),
  ].join("\n\n");
}
