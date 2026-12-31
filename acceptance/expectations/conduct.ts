import { z } from "zod";
import { argsText, callLine, callsByMessage, serverCalls, type ServerCall } from "../calls";
import { type ToolCall, toolCallSchema } from "../tool-call";
import { differences } from "./contains";
import { judged } from "./judged";
import { defineKind, type Evidence, type Finding } from "./kind";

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

/** One tool or several: none of them was called. */
const noneOf = z.preprocess((value) => (Array.isArray(value) ? value : [value]), z.array(meant).min(1));

/**
 * A Conduct expectation: the coach called a tool, or didn't call one or any of
 * several, at all or before something else, and what the first such call
 * returned. Only the server's tools count, and a call counts whether or not
 * it worked.
 *
 * What it came before can also be something the runner said, in words that
 * follow on "the runner". The judge finds the message, and code the order.
 */
export const conduct = defineKind(
  "conduct",
  {
    called: meant.optional(),
    "not called": noneOf.optional(),
    before: before.optional(),
    "before the runner": z.string().trim().min(1).optional(),
    "first result": z.record(z.string(), z.unknown()).optional(),
  },
  async ({ called, "not called": notCalled, before, "before the runner": did, "first result": result }, evidence) => {
    const calls = serverCalls(evidence.session);
    const order = did !== undefined ? ` before the runner ${did}` : before === undefined ? "" : ` before ${typeof before === "string" ? before : named(before)}`;
    const returned = result === undefined ? "" : `, and the first time it returned ${JSON.stringify(result)}`;
    const expected = called ? `${named(called)} was called${order}${returned}` : `${noneWas(notCalled!)}${order}`;
    if (did !== undefined) return { expected, ...(await besideTheRunner(calls, { called, notCalled, did, result }, evidence)) };
    const reason = called ? whyNotCalled(calls, called, before, result) : whyCalled(calls, notCalled!, before);
    return {
      verdict: reason === undefined ? "passed" : "failed",
      expected,
      found: calls.length === 0 ? "The coach called no tools." : calls.map(({ number, call }) => `${number}. ${callLine(call)}`).join("\n"),
      reason,
    };
  },
  {
    names: ({ called, "not called": notCalled = [], before, "first result": output }) => ({
      calls: [
        ...[...(called ? [called] : []), ...notCalled].map((call) => ({ call, made: false, output })),
        ...(typeof before === "object" ? [{ call: before, made: false }] : []),
      ],
    }),
    judged: ({ "before the runner": did }) => (did === undefined ? false : "in part"),
    problemWith: ({ called, "not called": notCalled, before, "before the runner": did, "first result": result }) => {
      if ((called === undefined) === (notCalled === undefined)) return "a tool is either called or not called: give one of the two";
      if (before !== undefined && did !== undefined) return `give either "before" or "before the runner"`;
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
  return whyOther(first, result);
}

/** Why `call` didn't return `result`, or undefined if it did or nothing is said about that. */
function whyOther({ call, number }: ServerCall, result: Record<string, unknown> | undefined): string | undefined {
  const wrong = result ? differences(result, call.result?.output) : [];
  return wrong.length === 0 ? undefined : `call ${number} returned something else: ${wrong.join("; ")}`;
}

/**
 * Which call of `unwanted` shouldn't have been made, or undefined if there's
 * none. If what it mustn't come before never happened, any call came too early.
 */
function whyCalled(calls: ServerCall[], unwanted: ToolCall[], before: Before | undefined): string | undefined {
  const first = firstOf(calls, ...unwanted);
  if (!first) return undefined;
  if (before === FIRST_REPLY && first.turn !== 1) return undefined;
  if (typeof before === "object") {
    const other = firstOf(calls, before);
    if (other && other.number <= first.number) return undefined;
  }
  return `${named(meantBy(first, unwanted))} was called, as call ${first.number}`;
}

/**
 * Whether a tool was, or none of several was, called before the runner did
 * what `did` says. The judge is only asked if it matters, and says which of
 * the runner's messages it was by quoting it. If the quote is in several, the
 * verdict has to be the same whichever it was.
 */
async function besideTheRunner(
  calls: ServerCall[],
  { called, notCalled = [], did, result }: { called?: ToolCall; notCalled?: ToolCall[]; did: string; result?: Record<string, unknown> },
  evidence: Evidence,
): Promise<Omit<Finding, "expected">> {
  const listed = calls.length === 0 ? "The coach called no tools." : callsByMessage(calls);
  const finding = (verdict: Finding["verdict"], ...reasons: (string | undefined)[]) => ({ verdict, found: listed, reason: reasons.filter(Boolean).join("\n") || undefined });

  const about = called ? [called] : notCalled;
  const first = firstOf(calls, ...about);
  if (!first) return called ? finding("failed", `${named(called)} wasn't called`) : finding("passed");
  const at = `${named(meantBy(first, about))} was ${called ? "first called as" : "called, as"} call ${first.number}, after the runner's message ${first.turn}`;
  // Nothing comes before their first message, so whatever they did, it was later than this.
  if (!called && first.turn === 1) return finding("failed", at);

  const { verdict, quote, messages: quoted, why } = await judged(evidence, `The runner ${did}`, "runner");
  if (quote === null) return finding("unclear", why);
  const messages = quoted.filter((message) => message > 1);
  const which = `message${quoted.length > 1 ? "s" : ""} ${quoted.join(" and ")}`;
  const found = `${verdict === "passed" ? `The runner's ${which}` : "The closest the runner came"}: ${JSON.stringify(quote)}\n\n${listed}`;
  if (verdict === "unclear") return { ...finding("unclear", `The judge said unclear about "The runner ${did}"`, why), found };
  if (verdict === "failed") return { ...finding("failed", `${at}, and the runner never did`, why), found };
  if (messages.length === 0) return { ...finding("unclear", "The judge quoted the runner's first message, which nothing can come before", why), found };

  const early = messages.filter((message) => first.turn < message);
  if (early.length > 0 && early.length < messages.length) {
    return { ...finding("unclear", `${at}, and the line that the judge quoted is in the runner's ${which}`, why), found };
  }
  const wrong = (early.length > 0) === (called !== undefined) ? called && whyOther(first, result) : at;
  return { ...finding(wrong ? "failed" : "passed", wrong, why), found };
}

const matches = ({ call }: ServerCall, { tool, args }: ToolCall): boolean => call.tool === tool && differences(args, call.args).length === 0;

/** The first call of any of `wanted`. */
const firstOf = (calls: ServerCall[], ...wanted: ToolCall[]): ServerCall | undefined => calls.find((call) => wanted.some((one) => matches(call, one)));

/** Which of `wanted` it is that `call` is a call of. */
const meantBy = (call: ServerCall, wanted: ToolCall[]): ToolCall => wanted.find((one) => matches(call, one))!;

const named = ({ tool, args }: ToolCall): string => `${tool}${argsText(args)}`;

const noneWas = (tools: ToolCall[]): string => (tools.length === 1 ? `${named(tools[0]!)} wasn't called` : `None of ${tools.map(named).join(", ")} was called`);
