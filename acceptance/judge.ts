// The judge: a program that decides whether a statement about what the coach,
// or the runner, said is true of a conversation (README, "The judge is a program too").
import { z } from "zod";
import { runProgram } from "./command";
import type { Meter } from "./limits";
import type { Spoken } from "./session";

/** What the judge is asked. It's all it's given to go by. The statement is about what `quoting` said, and it's their words that have to show it. */
export type Question = { statement: string; quoting: Spoken["speaker"]; conversation: Spoken[] };

/** What it cost, if anything. */
const dollars = z.number().nonnegative().default(0);
const answer = z.object({
  dollars,
  verdict: z.enum(["passed", "failed", "unclear"]),
  /** The words that decide it, as they were said. */
  quote: z.string().nullish(),
  /** The judge's reason, in a line or a few. */
  why: z.string().nullish(),
});

const outOfMoney = z.object({ outOf: z.literal("dollars"), dollars });

export type Judgement = Omit<z.infer<typeof answer>, "dollars">;

export type JudgeProgram = {
  program: string;
  folder: string;
  /** The model it's to use, if not its own choice. */
  model?: string;
};

/** What the judge says. What it cost is added to `meter`. Its word isn't evidence: whether somebody said what it quotes is for the caller to check. */
export async function judgementOf({ program, folder, model }: JudgeProgram, question: Question, meter: Meter): Promise<Judgement> {
  const { left } = meter;
  const env = { ACCEPTANCE_DOLLARS_LEFT: left.dollars.toFixed(4), ...(model && { ACCEPTANCE_MODEL: model }) };
  const { code, output, cutOff } = await runProgram(program, { folder, input: JSON.stringify(question), env, milliseconds: left.milliseconds });
  if (cutOff || code !== 0) meter.missed();
  if (cutOff) meter.end("minutes");
  if (code !== 0) throw new Error(`ended with exit code ${code}`);
  let printed: unknown;
  try {
    printed = JSON.parse(output);
  } catch {
    throw new Error("printed something that isn't JSON");
  }
  const spent = outOfMoney.safeParse(printed).data;
  if (spent) {
    meter.addDollars(spent.dollars);
    meter.end("dollars");
  }
  const { data } = answer.safeParse(printed);
  if (!data) throw new Error('printed no verdict, like {"verdict": "passed" | "failed" | "unclear", "quote": "…"}');
  meter.addDollars(data.dollars);
  return data;
}
