// The coach under test: a program that takes one message from the runner and
// does the coach's turn (README, "The coach and the runner are programs").
import { z } from "zod";
import { runProgram } from "./command";
import type { SessionEvent } from "./session";

/** What the server's tools are called in a Claude Code session, before their own names. */
const OURS = "mcp__ai-running-coach__";

export type CoachTurn = {
  program: string;
  /** The folder the program works in: the same one all session. */
  folder: string;
  /** The server's MCP endpoint. */
  server: URL;
  /** Identifies the session, as a UUID. */
  session: string;
  /** Which of the runner's messages this is, from 1. */
  turn: number;
  message: string;
};

/** The parts of Claude Code's stream-json lines that a session's record is made from. */
const block = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("tool_use"), id: z.string(), name: z.string(), input: z.record(z.string(), z.unknown()) }),
  z.object({ type: z.literal("tool_result"), tool_use_id: z.string(), content: z.unknown(), is_error: z.boolean().nullish() }),
]);
const message = z.object({ type: z.enum(["assistant", "user"]), message: z.object({ content: z.array(z.unknown()) }) });
const result = z.object({ type: z.literal("result"), subtype: z.string(), is_error: z.boolean(), result: z.string().optional() });

/** Has the coach do one turn, adding all it did to `events`. Fails if the turn didn't end well. */
export async function coachTurn({ program, folder, server, session, turn, message }: CoachTurn, events: SessionEvent[]): Promise<void> {
  const env = { ACCEPTANCE_SERVER: server.href, ACCEPTANCE_SESSION: session, ACCEPTANCE_TURN: String(turn) };
  const { code, output } = await runProgram(program, { folder, input: message, env });
  const end = record(output, events);
  if (code !== 0) throw new Error(`ended with exit code ${code}`);
  if (!end) throw new Error("ended without saying that its turn was over");
  if (end.is_error || end.subtype !== "success") throw new Error(`ended its turn with an error (${end.subtype})${end.result ? `: ${end.result}` : ""}`);
}

/** Adds what the printed lines say the coach did to `events`, and returns the line that ended the turn. */
function record(output: string, events: SessionEvent[]): z.infer<typeof result> | undefined {
  const calls = new Map<string, SessionEvent & { kind: "call" }>();
  let end: z.infer<typeof result> | undefined;
  for (const line of output.split("\n").filter((line) => line.trim() !== "")) {
    const printed = readLine(line);
    end = result.safeParse(printed).data ?? end;
    for (const content of message.safeParse(printed).data?.message.content ?? []) {
      // Others, like thinking, aren't part of what the coach said or did.
      const { data } = block.safeParse(content);
      if (data?.type === "text") events.push({ kind: "coach", text: data.text });
      if (data?.type === "tool_use") {
        const ofServer = data.name.startsWith(OURS);
        const call = { kind: "call" as const, ofServer, tool: ofServer ? data.name.slice(OURS.length) : data.name, args: data.input, result: null };
        calls.set(data.id, call);
        events.push(call);
      }
      if (data?.type === "tool_result") {
        const call = calls.get(data.tool_use_id);
        if (call) call.result = { failed: data.is_error ?? false, output: outputOf(data.content) };
      }
    }
  }
  return end;
}

function readLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    throw new Error("printed a line that isn't JSON");
  }
}

/** A tool's result as the coach saw it: the JSON the server's tools return, or the text. */
function outputOf(content: unknown): unknown {
  const blocks = z.array(z.object({ text: z.string() })).safeParse(content).data;
  const text = blocks ? blocks.map((block) => block.text).join("\n") : content;
  try {
    return typeof text === "string" ? JSON.parse(text) : text;
  } catch {
    return text;
  }
}
