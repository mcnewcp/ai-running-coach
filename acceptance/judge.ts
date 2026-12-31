// The judge: a program that decides whether a statement about what the coach,
// or the runner, said is true of a conversation (README, "The judge is a program too").
import { z } from "zod";
import { type AnsweringProgram, answerOf } from "./answer";
import type { Meter } from "./limits";
import type { Spoken } from "./session";

/** What the judge is asked. It's all it's given to go by. The statement is about what `quoting` said, and it's their words that have to show it. */
export type Question = { statement: string; quoting: Spoken["speaker"]; conversation: Spoken[] };

const judgement = z.object({
  verdict: z.enum(["passed", "failed", "unclear"]),
  /** The words that decide it, as they were said. */
  quote: z.string().nullish(),
  /** The judge's reason, in a line or a few. */
  why: z.string().nullish(),
});

export type Judgement = z.infer<typeof judgement>;

/** What the judge says. What it cost is added to `meter`. Its word isn't evidence: whether somebody said what it quotes is for the caller to check. */
export const judgementOf = (program: AnsweringProgram, question: Question, meter: Meter): Promise<Judgement> =>
  answerOf(program, question, judgement, 'no verdict, like {"verdict": "passed" | "failed" | "unclear", "quote": "…"}', meter);
