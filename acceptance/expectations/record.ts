import { z } from "zod";
import { toolCallSchema } from "../tool-call";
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
      expected: `${call.tool}(${JSON.stringify(call.args)}) contains ${JSON.stringify(contains)}`,
      found: typeof output === "string" ? output : JSON.stringify(output),
      reason: reasons.join("\n") || undefined,
    };
  },
  { names: ({ call, contains }) => ({ calls: [{ call, made: true, output: contains }] }) },
);
