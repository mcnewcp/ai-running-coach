// The simulated runner: a program that plays the runner from the brief and
// the conversation so far (README, "The coach and the runner are programs").
import { z } from "zod";
import { runProgram } from "./command";
import type { Brief } from "./scenario";
import type { Spoken } from "./session";

const reply = z.union([z.strictObject({ says: z.string().trim().min(1) }), z.strictObject({ done: z.literal(true) })]);

/** What the runner says next, or null if they're done. */
export async function runnerSays(program: string, folder: string, brief: Brief, conversation: Spoken[]): Promise<string | null> {
  const { code, output } = await runProgram(program, { folder, input: JSON.stringify({ brief, conversation }) });
  if (code !== 0) throw new Error(`ended with exit code ${code}`);
  let printed: unknown;
  try {
    printed = JSON.parse(output);
  } catch {
    throw new Error("printed something that isn't JSON");
  }
  const { data } = reply.safeParse(printed);
  if (!data) throw new Error('printed neither {"says": "…"} nor {"done": true}');
  return "says" in data ? data.says : null;
}
