import { askJudge } from "./ask-judge";
import { defineKind } from "./kind";

/** A Conversation expectation: a plain statement about what the coach said, which a judge decides. */
export const conversation = defineKind(
  "conversation",
  {},
  async (_, evidence, statement) => {
    const { verdict, quote, why } = await askJudge(evidence, statement, "coach");
    return { verdict, expected: statement, found: quote ?? "Nothing the coach said was quoted.", reason: why };
  },
  { names: () => ({}), judged: () => true },
);
