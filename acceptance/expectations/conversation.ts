import type { Judgement } from "../judge";
import { conversationOf } from "../session";
import { defineKind, type Finding, type Verdict } from "./kind";
import { quotedIn } from "./quote";

/**
 * A Conversation expectation: a plain statement about what the coach said,
 * which a judge decides. A verdict only stands on a line that the coach did
 * say. Without one it's unclear, whatever the judge made of it, and so it is
 * if the judge gives no answer.
 */
export const conversation = defineKind(
  "conversation",
  {},
  async (_, { session, judge }, statement) => {
    const finding = (verdict: Verdict, quote: string | null, ...reasons: (string | null | undefined)[]): Finding => ({
      verdict,
      expected: statement,
      found: quote ?? "Nothing the coach said was quoted.",
      reason: reasons.filter(Boolean).join("\n") || undefined,
    });

    const said = conversationOf(session);
    let judgement: Judgement;
    try {
      judgement = await judge({ statement, conversation: said });
    } catch (error) {
      return finding("unclear", null, `There's no verdict: the judge ${(error as Error).message}.`);
    }
    const { verdict, quote, why } = judgement;
    const coachs = said.filter(({ speaker }) => speaker === "coach").map(({ text }) => text);
    if (quote && quotedIn(coachs, quote).length > 0) return finding(verdict, quote, why);
    const instead = quote ? `quoted a line that isn't the coach's: ${JSON.stringify(quote)}` : "quoted nothing";
    return finding("unclear", null, `The judge said ${verdict}, but ${instead}`, why);
  },
  { names: () => ({}), judged: true },
);
