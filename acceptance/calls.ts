// The session's own record of the tools the coach called, as it's shown.
import type { SessionEvent } from "./session";
import { jsonWithoutPrivate, withoutPrivate } from "./report/private";

export type CallEvent = SessionEvent & { kind: "call" };

/** A call of one of the server's tools, and where in the session it came. */
export type ServerCall = {
  call: CallEvent;
  /** Its place among the calls of the server's tools, from 1. */
  number: number;
  /** Which of the runner's messages the coach was answering, from 1. */
  turn: number;
};

/** The calls of the server's own tools, in order. What the session brings along, like `ToolSearch`, isn't among them. */
export function serverCalls(session: SessionEvent[]): ServerCall[] {
  const calls: ServerCall[] = [];
  let turn = 0;
  for (const event of session) {
    if (event.kind === "runner") turn++;
    if (event.kind === "call" && event.ofServer) calls.push({ call: event, number: calls.length + 1, turn });
  }
  return calls;
}

/**
 * The calls of the server's tools a line each, with their numbers, under the
 * runner's message that the coach was answering. With `others`, which of
 * the session's own tools it used is there too, without a number.
 */
export function callsByMessage(session: SessionEvent[], { others = false } = {}): string {
  const numbers = new Map(serverCalls(session).map(({ call, number }) => [call, number]));
  const lines: string[] = [];
  let message = 0;
  let headed = 0;
  for (const event of session) {
    if (event.kind === "runner") message++;
    if (event.kind !== "call" || !(event.ofServer || others)) continue;
    if (headed !== message) lines.push(`After the runner's message ${message}:`);
    headed = message;
    // What the session's own tools were given can name places on the machine, and the Acceptance Report is public.
    lines.push(event.ofServer ? `${numbers.get(event)}. ${callLine(event)}` : `   ${event.tool} (the session's own)`);
  }
  return lines.join("\n");
}

/** The longest text to show of an argument. A document's whole text would hide the calls around it. */
const LONGEST = 120;

/** A call in one line: the tool, what it was given, and what came of it if it wasn't done. */
export function callLine({ tool, args, result }: CallEvent): string {
  return `${tool}${argsText(args)}${outcome(result)}`;
}

/** Arguments as they follow a tool's name, or nothing if there are none. What's private goes before a text is cut, or a part of it could be left. */
export const argsText = (args: Record<string, unknown>): string =>
  Object.keys(args).length === 0 ? "" : ` ${JSON.stringify(args, (_, value: unknown) => (typeof value === "string" ? shortened(withoutPrivate(value)) : value))}`;

function outcome(result: CallEvent["result"]): string {
  if (result === null) return " → nothing came back";
  if (result.failed) {
    const why = typeof result.output === "string" ? result.output : jsonWithoutPrivate(result.output);
    return ` → failed: ${why.replace(/\s*\n\s*/g, " ")}`;
  }
  // A document that wasn't written isn't an error to the tools.
  return (result.output as { status?: unknown } | null)?.status === "conflict" ? " → conflict: nothing was written" : "";
}

const shortened = (text: string): string => (text.length <= LONGEST ? text : `${text.slice(0, LONGEST)}… (${text.length} characters)`);
