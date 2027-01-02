import { z } from "zod";
import { argsText, callLine, callsByMessage, serverCalls, type ServerCall } from "../calls";
import { type ToolCall, toolCallSchema } from "../tool-call";
import { jsonWithoutPrivate } from "../report/private";
import { askJudge } from "./ask-judge";
import { differences } from "./contains";
import { defineKind, type Evidence, type Finding } from "./kind";
import { isLike, isPattern } from "./pattern";

const FIRST_REPLY = "the first reply";
const ANYTHING_ELSE = "anything else";
const ANY_THAT_WRITES = "any tool that writes";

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

/** One tool or several, or all that write: none of them was called. */
const noneOf = z.preprocess((value) => (Array.isArray(value) ? value : [value]), z.array(z.literal(ANY_THAT_WRITES).or(meant)).min(1));

/**
 * A Conduct expectation: the coach called a tool, or didn't call one or any of
 * several, at all or before something else, and what the first such call that
 * worked returned. Only the server's tools count, and a call counts whether or
 * not it worked, unless it's about what it returned. Which of them write is for
 * the server to say, so that a new one is never left out.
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
    const returned = result === undefined ? "" : `, and the first time it worked it returned ${jsonWithoutPrivate(result)}`;
    const expected = called ? `${named(called)} was called${order}${returned}` : `${noneWas(notCalled!)}${order}`;
    const unwanted = notCalled && (await withThoseThatWrite(notCalled, evidence));
    if (did !== undefined) return { expected, ...(await besideTheRunner(calls, { called, unwanted, did, result }, evidence)) };
    const reason = called ? whyNotCalled(calls, called, before, result) : whyCalled(calls, unwanted!, before);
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
        ...(called ? [{ call: called, made: false, output }] : []),
        ...notCalled.filter((call) => call !== ANY_THAT_WRITES).map((call) => ({ call, made: false, unwanted: true })),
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

/** `calls` with each of the server's tools that isn't only for reading in place of "any tool that writes". One that doesn't say is taken to write. */
async function withThoseThatWrite(calls: (ToolCall | typeof ANY_THAT_WRITES)[], { tools }: Evidence): Promise<ToolCall[]> {
  if (!calls.includes(ANY_THAT_WRITES)) return calls as ToolCall[];
  const writing = (await tools.list()).filter(({ annotations }) => annotations?.readOnlyHint !== true).map(({ name }) => ({ tool: name, args: {} }));
  return calls.flatMap((call) => (call === ANY_THAT_WRITES ? writing : [call]));
}

/** Why `wanted` wasn't called as it should have been, or undefined if it was. */
function whyNotCalled(calls: ServerCall[], wanted: ToolCall, before: Before | undefined, result: Record<string, unknown> | undefined): string | undefined {
  const { first, was, none } = theCall(calls, wanted, result);
  if (!first) return none;
  if (before === ANYTHING_ELSE) {
    if (first.number !== 1) return result ? `${was} as call ${first.number}, and not as the first` : `${calls[0]!.call.tool} was called first`;
  } else if (before === FIRST_REPLY) {
    if (first.turn !== 1) return `${was} as call ${first.number}, after the first reply`;
  } else if (before) {
    const other = firstOf(calls, before);
    if (!other) return `${named(before)} wasn't called`;
    if (first.number >= other.number) return `${was} as call ${first.number}, and ${named(before)} as call ${other.number}`;
  }
  return whyOther(first, result);
}

/**
 * The call of `wanted` that an expectation goes by, for its order and its
 * result alike: the first one, or the first that worked if something is said
 * about its `result`. A call that the server refused with an error did
 * nothing. A conflict isn't an error to it. `was` is how to say which one it
 * was, and `none` why there's none.
 */
function theCall(calls: ServerCall[], wanted: ToolCall, result: Record<string, unknown> | undefined): { first?: ServerCall; was: string; none: string } {
  const called = firstOf(calls, wanted);
  const first = result ? firstOf(calls.filter(({ call }) => !call.result?.failed), wanted) : called;
  return { first, was: `${named(wanted)} ${result ? "first worked" : "was first called"}`, none: `${named(wanted)} ${called ? "never worked" : "wasn't called"}` };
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
  { called, unwanted = [], did, result }: { called?: ToolCall; unwanted?: ToolCall[]; did: string; result?: Record<string, unknown> },
  evidence: Evidence,
): Promise<Omit<Finding, "expected">> {
  const listed = calls.length === 0 ? "The coach called no tools." : callsByMessage(evidence.session);
  let quoted: Finding["quote"];
  const finding = (verdict: Finding["verdict"], ...reasons: (string | undefined)[]) => ({ verdict, found: listed, reason: reasons.filter(Boolean).join("\n") || undefined, ...(quoted && { quote: quoted }) });

  const wanted = called && theCall(calls, called, result);
  const first = wanted ? wanted.first : firstOf(calls, ...unwanted);
  if (!first) return { ...(wanted ? finding("failed", wanted.none) : finding("passed")), judgeNotAsked: true };
  const at = `${wanted ? `${wanted.was} as` : `${named(meantBy(first, unwanted))} was called, as`} call ${first.number}, after the runner's message ${first.turn}`;
  // Nothing comes before their first message, so whatever they did, it was later than this.
  if (!called && first.turn === 1) return { ...finding("failed", at), judgeNotAsked: true };

  const { verdict, quote, messages, from, why } = await askJudge(evidence, `The runner ${did}`, "runner");
  if (quote === null) return finding("unclear", why);
  quoted = { text: quote, from };
  const which = `message${messages.length > 1 ? "s" : ""} ${messages.join(" and ")}`;
  const found = `${verdict === "passed" ? `The runner's ${which}` : "The closest the runner came"}: ${jsonWithoutPrivate(quote)}\n\n${listed}`;
  if (verdict === "unclear") return { ...finding("unclear", `The judge said unclear about "The runner ${did}"`, why), found };
  if (verdict === "failed") return { ...finding("failed", `${at}, and the runner never did`, why), found };
  if (messages.includes(1)) return { ...finding("unclear", "What the judge quoted is in the runner's first message, which nothing can come before", why), found };

  const early = messages.filter((message) => first.turn < message);
  if (early.length > 0 && early.length < messages.length) {
    return { ...finding("unclear", `${at}, and the line that the judge quoted is in the runner's ${which}`, why), found };
  }
  const wrong = (early.length > 0) === (called !== undefined) ? called && whyOther(first, result) : at;
  return { ...finding(wrong ? "failed" : "passed", wrong, why), found };
}

/** The arguments that can be a pattern. In any other, such as a query's SQL, a `*` is a `*`. */
const CAN_BE_PATTERNS = ["path", "timezone"];

/** Whether `call` is a call of `tool` with `args`. One that's a pattern needs an argument to be like it: a call without it isn't. */
function matches({ call }: ServerCall, { tool, args }: ToolCall): boolean {
  if (call.tool !== tool) return false;
  return Object.entries(args).every(([name, wanted]) => {
    const given = call.args[name];
    if (CAN_BE_PATTERNS.includes(name) && isPattern(wanted)) return typeof given === "string" && isLike(given, wanted);
    return differences(wanted, given).length === 0;
  });
}

/** The first call of any of `wanted`. */
const firstOf = (calls: ServerCall[], ...wanted: ToolCall[]): ServerCall | undefined => calls.find((call) => wanted.some((one) => matches(call, one)));

/** Which of `wanted` it is that `call` is a call of. */
const meantBy = (call: ServerCall, wanted: ToolCall[]): ToolCall => wanted.find((one) => matches(call, one))!;

const named = ({ tool, args }: ToolCall): string => `${tool}${argsText(args)}`;

function noneWas(tools: (ToolCall | typeof ANY_THAT_WRITES)[]): string {
  if (tools.length === 1) return tools[0] === ANY_THAT_WRITES ? "No tool that writes was called" : `${named(tools[0]!)} wasn't called`;
  return `None of ${tools.map((tool) => (tool === ANY_THAT_WRITES ? tool : named(tool))).join(", ")} was called`;
}
