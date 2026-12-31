import type { Judgement } from "../judge";
import { conversationOf, type Spoken } from "../session";
import type { Evidence, Verdict } from "./kind";
import { quotedIn } from "./quote";

export type Judged = {
  verdict: Verdict;
  /** The words it stands on, or null if there are none. Then it's unclear. */
  quote: string | null;
  /** Which of the speaker's messages the quote can be from, counting theirs from 1. */
  messages: number[];
  /** The judge's reason, or why its word isn't taken. */
  why: string | undefined;
};

/**
 * What the judge makes of `statement`, which is about what `quoting` said. A
 * verdict only stands on a line that they did say. Without one it's unclear,
 * whatever the judge made of it, and so it is if the judge gives no answer.
 */
export async function judged({ session, judge }: Evidence, statement: string, quoting: Spoken["speaker"]): Promise<Judged> {
  const unclear = (...why: (string | null | undefined)[]): Judged => ({ verdict: "unclear", quote: null, messages: [], why: why.filter(Boolean).join("\n") });

  const conversation = conversationOf(session);
  let judgement: Judgement;
  try {
    judgement = await judge({ statement, quoting, conversation });
  } catch (error) {
    return unclear(`There's no verdict: the judge ${(error as Error).message}.`);
  }
  const { verdict, quote, why } = judgement;
  const theirs = conversation.filter(({ speaker }) => speaker === quoting).map(({ text }) => text);
  const messages = quote ? quotedIn(theirs, quote).map((index) => index + 1) : [];
  if (quote && messages.length > 0) return { verdict, quote, messages, why: why || undefined };
  const instead = quote ? `quoted a line that isn't the ${quoting}'s: ${JSON.stringify(quote)}` : "quoted nothing";
  return unclear(`The judge said ${verdict}, but ${instead}`, why);
}
