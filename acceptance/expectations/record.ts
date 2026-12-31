import { z } from "zod";
import { toolCallSchema } from "../tool-call";
import { jsonWithoutPrivate } from "../walkthrough/private";
import { differences } from "./contains";
import { defineKind } from "./kind";

/** A Record expectation: a tool call, and what its output must contain. */
export const record = defineKind(
  "record",
  { call: toolCallSchema, contains: z.record(z.string(), z.unknown()) },
  async ({ call, contains }, { tools }) => {
    const { failed, output } = await tools.call(call);
    const reasons = failed ? [`${call.tool} failed`] : differences(contains, output);
    return {
      verdict: reasons.length === 0 ? "passed" : "failed",
      expected: `${call.tool}(${jsonWithoutPrivate(call.args)}) contains ${jsonWithoutPrivate(contains)}`,
      found: typeof output === "string" ? output : jsonWithoutPrivate(output),
      reason: reasons.join("\n") || undefined,
    };
  },
  { names: ({ call, contains }) => ({ calls: [{ call, made: true, output: contains }] }) },
);
