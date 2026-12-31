// The simulated runner: a program that plays the runner from the brief and
// the conversation so far (README, "The coach and the runner are programs").
import { z } from "zod";
import { runProgram } from "./command";
import type { Meter } from "./limits";
import type { Brief } from "./scenario";
import type { Spoken } from "./session";

/** What it cost, if anything. */
const dollars = z.number().nonnegative().default(0);
const reply = z.union([
  z.strictObject({ says: z.string().trim().min(1), dollars }),
  z.strictObject({ done: z.literal(true), dollars }),
  z.strictObject({ outOf: z.literal("dollars"), dollars }),
  z.strictObject({ error: z.string(), dollars }),
]);

export type RunnerProgram = {
  program: string;
  folder: string;
  /** The model it's to use, if not its own choice. */
  model?: string;
};

/** What the runner says next, or null if they're done. Adds what it cost to `meter`. */
export async function runnerSays({ program, folder, model }: RunnerProgram, brief: Brief, conversation: Spoken[], meter: Meter): Promise<string | null> {
  const { left } = meter;
  const env = { ACCEPTANCE_DOLLARS_LEFT: left.dollars.toFixed(4), ...(model && { ACCEPTANCE_MODEL: model }) };
  const { code, output, cutOff } = await runProgram(program, {
    folder,
    input: JSON.stringify({ brief, conversation }),
    env,
    milliseconds: left.milliseconds,
  });
  if (cutOff || code !== 0) meter.missed();
  if (cutOff) meter.end("minutes");
  if (code !== 0) throw new Error(`ended with exit code ${code}`);
  let printed: unknown;
  try {
    printed = JSON.parse(output);
  } catch {
    throw new Error("printed something that isn't JSON");
  }
  const { data } = reply.safeParse(printed);
  if (!data) throw new Error('printed neither {"says": "…"} nor {"done": true}');
  meter.addDollars(data.dollars);
  if ("outOf" in data) meter.end(data.outOf);
  if ("error" in data) throw new Error(`couldn't go on: ${data.error}`);
  return "says" in data ? data.says : null;
}
