import { z } from "zod";
import { argsText, callLine, serverCalls, type ServerCall } from "../calls";
import { type ToolCall, toolCallSchema } from "../tool-call";
import { differences } from "./contains";
import { defineKind } from "./kind";

const FIRST_REPLY = "the first reply";
const ANYTHING_ELSE = "anything else";

/** Which calls are meant: a tool's name, or the tool with arguments that the call must have, and may have others beside. */
const meant = z.union([z.string(), z.record(z.string(), z.unknown())]).transform((value, context): ToolCall => {
  const { data, error } = toolCallSchema.safeParse(typeof value === "string" ? { [value]: null } : value);
  if (!data) {
    for (const { message, path } of error.issues) context.addIssue({ code: "custom", message, path });
    return z.NEVER;
  }
  if (/^[a-z0-9]+(_[a-z0-9]+)*$/.test(data.tool)) return data;
  context.addIssue(`"${data.tool}" isn't one of the server's tools. Write the tool's own name, like log_run`);
  return z.NEVER;
});

/** What a call came before: something that isn't a call has spaces in it. */
const before = z.union([z.string(), z.record(z.string(), z.unknown())]).transform((value, context) => {
  if (value === FIRST_REPLY || value === ANYTHING_ELSE) return value;
  if (typeof value === "string" && value.includes(" ")) {
    context.addIssue(`write a tool, "${FIRST_REPLY}" or "${ANYTHING_ELSE}", not "${value}"`);
    return z.NEVER;
  }
  const { data, error } = meant.safeParse(value);
  if (data) return data;
  for (const { message, path } of error.issues) context.addIssue({ code: "custom", message, path });
  return z.NEVER;
});

/**
 * A Conduct expectation: the coach called a tool, or didn't, at all or before
 * something else, and what the first such call returned. Only the server's
 * tools count, and a call counts whether or not it worked.
 */
export const conduct = defineKind(
  "conduct",
  {
    called: meant.optional(),
    "not called": meant.optional(),
    before: before.optional(),
    "first result": z.record(z.string(), z.unknown()).optional(),
  },
  async ({ called, "not called": notCalled, before, "first result": result }, { session }) => {
    const calls = serverCalls(session);
    const order = before === undefined ? "" : ` before ${typeof before === "string" ? before : named(before)}`;
    const returned = result === undefined ? "" : `, and the first time it returned ${JSON.stringify(result)}`;
    const reason = called ? whyNotCalled(calls, called, before, result) : whyCalled(calls, notCalled!, before);
    return {
      verdict: reason === undefined ? "passed" : "failed",
      expected: called ? `${named(called)} was called${order}${returned}` : `${named(notCalled!)} wasn't called${order}`,
      found: calls.length === 0 ? "The coach called no tools." : calls.map(({ number, call }) => `${number}. ${callLine(call)}`).join("\n"),
      reason,
    };
  },
  {
    names: ({ called, "not called": notCalled, before, "first result": output }) => ({
      calls: [
        ...[called, notCalled].flatMap((call) => (call ? [{ call, made: false, output }] : [])),
        ...(typeof before === "object" ? [{ call: before, made: false }] : []),
      ],
    }),
    problemWith: ({ called, "not called": notCalled, before, "first result": result }) => {
      if ((called === undefined) === (notCalled === undefined)) return "a tool is either called or not called: give one of the two";
      if (notCalled && before === ANYTHING_ELSE) return `"before: ${ANYTHING_ELSE}" goes with a tool that's called`;
      if (notCalled && result) return `"first result" goes with a tool that's called`;
      return undefined;
    },
  },
);

type Before = z.infer<typeof before>;

/** Why `wanted` wasn't called as it should have been, or undefined if it was. */
function whyNotCalled(calls: ServerCall[], wanted: ToolCall, before: Before | undefined, result: Record<string, unknown> | undefined): string | undefined {
  const first = firstOf(calls, wanted);
  if (!first) return `${named(wanted)} wasn't called`;
  if (before === ANYTHING_ELSE) {
    if (first.number !== 1) return `${calls[0]!.call.tool} was called first`;
  } else if (before === FIRST_REPLY) {
    if (first.turn !== 1) return `${named(wanted)} was first called as call ${first.number}, after the first reply`;
  } else if (before) {
    const other = firstOf(calls, before);
    if (!other) return `${named(before)} wasn't called`;
    if (first.number >= other.number) return `${named(wanted)} was first called as call ${first.number}, and ${named(before)} as call ${other.number}`;
  }
  if (!result) return undefined;
  const wrong = differences(result, first.call.result?.output);
  return wrong.length === 0 ? undefined : `call ${first.number} returned something else: ${wrong.join("; ")}`;
}

/**
 * Which call of `unwanted` shouldn't have been made, or undefined if there's
 * none. If what it mustn't come before never happened, any call came too early.
 */
function whyCalled(calls: ServerCall[], unwanted: ToolCall, before: Before | undefined): string | undefined {
  const first = firstOf(calls, unwanted);
  if (!first) return undefined;
  if (before === FIRST_REPLY && first.turn !== 1) return undefined;
  if (typeof before === "object") {
    const other = firstOf(calls, before);
    if (other && other.number <= first.number) return undefined;
  }
  return `${named(unwanted)} was called, as call ${first.number}`;
}

const firstOf = (calls: ServerCall[], { tool, args }: ToolCall): ServerCall | undefined =>
  calls.find(({ call }) => call.tool === tool && differences(args, call.args).length === 0);

const named = ({ tool, args }: ToolCall): string => `${tool}${argsText(args)}`;
