import type { ScenarioRun } from "../run";
import { list } from "./markdown";

/** Where the runner stands, and what the simulated runner was given to go by. */
export function brief({ scenario: { standing, brief } }: ScenarioRun): string {
  const items = (title: string, all: string[]) => (all.length === 0 ? [] : [`**${title}:**`, list(all)]);
  return [
    "### The runner's brief",
    `**Where they stand:** ${standing}`,
    `**Who they are:** ${brief.is}`,
    `**What they want:** ${brief.wants}`,
    ...items("What they know", brief.knows),
    ...items("What they say only when asked", brief.saysOnlyWhenAsked),
    `**They're done when:** ${brief.isDoneWhen}`,
  ].join("\n\n");
}
