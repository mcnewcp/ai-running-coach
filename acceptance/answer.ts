// The runner and the judge: programs that are asked something as JSON on
// stdin, and answer with one JSON object (README, "The coach and the runner
// are programs" and "The judge is a program too").
import { z } from "zod";
import { runProgram } from "./command";
import type { Meter } from "./limits";

export type AnsweringProgram = {
  player: "runner" | "judge";
  program: string;
  /** The folder it works in. */
  folder: string;
  /** The model it's to use, if not its own choice. */
  model?: string;
};

/** What any answer can have beside what was asked: what it cost, and the model that gave it. */
const cost = z.object({ dollars: z.number().nonnegative() });
const by = z.object({ model: z.string() });
const outOfMoney = z.object({ outOf: z.literal("dollars") });

/**
 * What the program answers, as `schema` reads it. What it cost is added to
 * `meter` first, whatever becomes of the answer: also if it's no use, or the
 * program failed. Fails if there's no such answer, with `wanted` to say what
 * it should have been, or if a limit was reached.
 */
export async function answerOf<T>({ player, program, folder, model }: AnsweringProgram, question: object, schema: z.ZodType<T>, wanted: string, meter: Meter): Promise<T> {
  const { left } = meter;
  const env = { ACCEPTANCE_DOLLARS_LEFT: left.dollars.toFixed(4), ...(model && { ACCEPTANCE_MODEL: model }) };
  const { code, output, cutOff } = await runProgram(program, { folder, input: JSON.stringify(question), env, milliseconds: left.milliseconds, timeIsUp: () => meter.timeIsUp() });
  const printed = parsed(output);
  meter.addDollars(cost.safeParse(printed).data?.dollars);
  meter.addModel(player, by.safeParse(printed).data?.model);

  if (cutOff) meter.end("minutes");
  if (code !== 0) throw new Error(`ended with exit code ${code}`);
  if (printed === undefined) throw new Error("printed something that isn't JSON");
  if (outOfMoney.safeParse(printed).success) meter.end("dollars");
  const { data, success } = schema.safeParse(printed);
  if (!success) throw new Error(`printed ${wanted}`);
  return data;
}

function parsed(output: string): unknown {
  try {
    return JSON.parse(output);
  } catch {
    return undefined;
  }
}
