import type { ScenarioRun } from "../run";
import { conversationOf } from "../session";
import { quoted } from "./markdown";

const SPEAKERS = { runner: "Runner", coach: "Coach" };

/** The conversation as the runner saw it. */
export function conversation({ session }: ScenarioRun): string {
  const lines = conversationOf(session).map(({ speaker, text }) => `**${SPEAKERS[speaker]}:**\n\n${quoted(text)}`);
  return ["### The conversation", ...(lines.length > 0 ? lines : ["There was none."])].join("\n\n");
}
