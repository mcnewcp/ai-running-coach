// The judge: a program that decides whether a statement about a conversation,
// or about the Athlete Record after it, is true (README, "The judge is a program too").
import { z } from "zod";
import { type AnsweringProgram, answerOf } from "./answer";
import type { Meter } from "./limits";
import type { Spoken } from "./session";

/** What the judge is asked. It's all it's given to go by. */
export type Question = {
  statement: string;
  /** Whose words have to show it: those of the one it's about, or anything that was said or `shown`. It only passes by what was `shown`, if anything was. */
  quoting: Spoken["speaker"] | "anything";
  conversation: Spoken[];
  /** Part of the Athlete Record as it was after the session, if the statement is about that. */
  shown?: string;
};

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
