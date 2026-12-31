import { callLine } from "../calls";
import type { ScenarioRun } from "../run";
import { verbatim } from "./markdown";

/** The tools the coach called, in order. The numbers are the ones that Conduct expectations give the calls. */
export function toolCalls({ session }: ScenarioRun): string {
  const lines: string[] = [];
  let message = 0;
  let headed = 0;
  let number = 0;
  for (const event of session) {
    if (event.kind === "runner") message++;
    if (event.kind !== "call") continue;
    if (headed !== message) lines.push(`After the runner's message ${message}:`);
    headed = message;
    // What the session's own tools were given can name places on the machine, and the Walkthrough is public.
    lines.push(event.ofServer ? `${++number}. ${callLine(event)}` : `   ${event.tool} (the session's own)`);
  }
  return ["### The tools the coach called", lines.length === 0 ? "It called none." : verbatim(lines.join("\n"))].join("\n\n");
}
