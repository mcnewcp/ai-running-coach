import { z } from "zod";
import { toolCallSchema } from "../tool-call";
import { jsonWithoutPrivate } from "../report/private";
import { askJudge } from "./ask-judge";
import { documentPath } from "./document";
import { defineKind } from "./kind";
import { nameOf, type Shown, shownOf } from "./shown";

/**
 * An expectation about the Athlete Record that code can't decide: a plain
 * statement, which a judge decides by the conversation and by what it's shown,
 * a document or the output of a call. If there's nothing to show it isn't
 * asked, and the expectation fails unless the scenario says that it passes.
 */
export const judged = defineKind(
  "judged",
  { shown: z.union([documentPath, toolCallSchema]), "if there's nothing": z.literal("it passes").optional() },
  async ({ shown: source, "if there's nothing": ifNothing }, evidence, statement) => {
    let shown: Shown;
    try {
      shown = await shownOf(source, evidence.tools);
    } catch (error) {
      return { verdict: "failed", expected: statement, found: (error as Error).message, reason: "What the judge was to be shown couldn't be read", judgeNotAsked: true };
    }
    if (shown.text === "") {
      const [verdict, reason] = ifNothing
        ? (["passed", "There was nothing to show the judge. The scenario says that it then passes."] as const)
        : (["failed", "There was nothing to show the judge, and the scenario doesn't say that it then passes."] as const);
      return { verdict, expected: statement, found: `Nothing: ${nameOf(source)} is empty or isn't there.`, reason, judgeNotAsked: true };
    }
    const { verdict, quote, from, why } = await askJudge(evidence, statement, "anything", shown);
    const quoted = quote === null ? "" : `The judge quoted ${from}: ${jsonWithoutPrivate(quote)}\n\n`;
    return { verdict, expected: statement, found: `${quoted}The judge was shown ${nameOf(source)}:\n\n${shown.text}`, reason: why, ...(quote !== null && { quote: { text: quote, from } }) };
  },
  {
    names: ({ shown }) => (typeof shown === "string" ? { documents: [shown] } : { calls: [{ call: shown, made: true, onlyReads: true }] }),
    judged: () => true,
  },
);
