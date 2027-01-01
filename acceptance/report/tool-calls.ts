import { callsByMessage } from "../calls";
import type { ScenarioRun } from "../run";
import { verbatim } from "./markdown";

/** The tools the coach called, in order. The numbers are the ones that Conduct expectations give the calls. */
export function toolCalls({ session }: ScenarioRun): string {
  const calls = callsByMessage(session, { others: true });
  return ["### The tools the coach called", calls === "" ? "It called none." : verbatim(calls)].join("\n\n");
}
