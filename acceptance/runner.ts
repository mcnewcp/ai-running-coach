// The simulated runner: a program that plays the runner from the brief and
// the conversation so far (README, "The coach and the runner are programs").
import { z } from "zod";
import { type AnsweringProgram, answerOf } from "./answer";
import type { Meter } from "./limits";
import type { Brief } from "./scenario";
import type { Spoken } from "./session";

const reply = z.union([z.object({ says: z.string().trim().min(1) }), z.object({ done: z.literal(true) }), z.object({ error: z.string() })]);

/** What the runner says next, or null if they're done. Adds what it cost to `meter`. */
export async function runnerSays(program: AnsweringProgram, brief: Brief, conversation: Spoken[], meter: Meter): Promise<string | null> {
  const answer = await answerOf(program, { brief, conversation }, reply, 'neither {"says": "…"} nor {"done": true}', meter);
  if ("error" in answer) throw new Error(`couldn't go on: ${answer.error}`);
  return "says" in answer ? answer.says : null;
}
