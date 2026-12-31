import type { Judgement, Question } from "../judge";
import { conversationOf } from "../session";
import { jsonWithoutPrivate } from "../walkthrough/private";
import type { Evidence, Verdict } from "./kind";
import { quotedIn } from "./quote";
import type { Shown } from "./shown";

export type Judged = {
  verdict: Verdict;
  /** The words it stands on, or null if there are none. Then it's unclear. */
  quote: string | null;
  /** Which of the messages that count the quote can be from, counting those from 1. */
  messages: number[];
  /** Who said it, or that it's from what the judge was shown. Empty without a quote. */
  from: string;
  /** The judge's reason, or why its word isn't taken. */
  why: string | undefined;
};

/**
 * What the judge makes of `statement`. If it's about what `quoting` said, a
 * verdict only stands on a line that they did say. If the judge is `shown`
 * something beside the conversation, it can also stand on that, or on anybody's
 * line. Without such a line it's unclear, whatever the judge made of it, and
 * so it is if the judge gives no answer.
 */
export async function askJudge({ session, judge }: Evidence, statement: string, quoting: Question["quoting"], shown?: Shown): Promise<Judged> {
  const unclear = (...why: (string | null | undefined)[]): Judged => ({ verdict: "unclear", quote: null, messages: [], from: "", why: why.filter(Boolean).join("\n") });

  const conversation = conversationOf(session);
  let judgement: Judgement;
  try {
    judgement = await judge({ statement, quoting, conversation, ...(shown && { shown: shown.text }) });
  } catch (error) {
    return unclear(`There's no verdict: the judge ${(error as Error).message}.`);
  }
  const { verdict, quote, why } = judgement;
  if (!quote) return unclear(`The judge said ${verdict}, but quoted nothing`, why);
  const counting = conversation.filter(({ speaker }) => quoting === "anything" || speaker === quoting);
  const messages = quotedIn(counting.map(({ text }) => text), quote).map((index) => index + 1);
  const from = shown?.has(quote) ? "what it was shown" : messages.length > 0 ? `the ${counting[messages[0]! - 1]!.speaker}` : null;
  if (from) return { verdict, quote, messages, from, why: why || undefined };
  const wrong = quoting === "anything" ? "a line that was neither said nor shown" : `a line that isn't the ${quoting}'s`;
  return unclear(`The judge said ${verdict}, but quoted ${wrong}: ${jsonWithoutPrivate(quote)}`, why);
}
