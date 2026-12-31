// The judge: a program that decides whether a statement about what the coach
// said is true of a conversation (README, "The judge is a program too").
import { z } from "zod";
import { runProgram } from "./command";
import type { Spoken } from "./session";

/** What the judge is asked. It's all it's given to go by. */
export type Question = { statement: string; conversation: Spoken[] };

const answer = z.object({
  verdict: z.enum(["passed", "failed", "unclear"]),
  /** The coach's words that decide it, as the coach said them. */
  quote: z.string().nullish(),
  /** The judge's reason, in a line or a few. */
  why: z.string().nullish(),
});

export type Judgement = z.infer<typeof answer>;

/** What the judge says. Its word isn't evidence: whether the coach said what it quotes is for the caller to check. */
export async function judgementOf(program: string, folder: string, question: Question): Promise<Judgement> {
  const { code, output } = await runProgram(program, { folder, input: JSON.stringify(question) });
  if (code !== 0) throw new Error(`ended with exit code ${code}`);
  let printed: unknown;
  try {
    printed = JSON.parse(output);
  } catch {
    throw new Error("printed something that isn't JSON");
  }
  const { data } = answer.safeParse(printed);
  if (!data) throw new Error('printed no verdict, like {"verdict": "passed" | "failed" | "unclear", "quote": "…"}');
  return data;
}
