// The coach under test: a program that takes one message from the runner and
// does the coach's turn (README, "The coach and the runner are programs").
import { z } from "zod";
import { runProgram } from "./command";
import type { Meter } from "./limits";
import type { SessionEvent } from "./session";

/** What the server's tools are called in a Claude Code session, before their own names. */
const OURS = "mcp__ai-running-coach__";

/** How a coach program says, in place of Claude Code, that it stopped the turn itself. Its reason goes into the Acceptance Report. */
const STOPPED = "stopped";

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
  /** The model it's to use, if not its own choice. */
  model?: string;
};

/** The parts of Claude Code's stream-json lines that a session's record is made from. */
const block = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("tool_use"), id: z.string(), name: z.string(), input: z.record(z.string(), z.unknown()) }),
  z.object({ type: z.literal("tool_result"), tool_use_id: z.string(), content: z.unknown(), is_error: z.boolean().nullish() }),
]);
const message = z.object({ type: z.enum(["assistant", "user"]), message: z.object({ content: z.array(z.unknown()) }) });
const init = z.object({ type: z.literal("system"), subtype: z.literal("init"), model: z.string() });
const result = z.object({
  type: z.literal("result"),
  subtype: z.string(),
  is_error: z.boolean(),
  result: z.string().optional(),
  num_turns: z.number().optional(),
  /** Of the whole session so far, not only this turn. */
  total_cost_usd: z.number().optional(),
});

/**
 * Has the coach do one turn, adding all it did to `events` and what it took to
 * `meter`. Fails if the turn didn't end well, or reached a limit.
 */
export async function coachTurn({ program, folder, server, session, turn, message, model }: CoachTurn, meter: Meter, events: SessionEvent[]): Promise<void> {
  const { left } = meter;
  const env = {
    ACCEPTANCE_SERVER: server.href,
    ACCEPTANCE_SESSION: session,
    ACCEPTANCE_TURN: String(turn),
    ACCEPTANCE_TURNS_LEFT: String(left.turns),
    ACCEPTANCE_DOLLARS_LEFT: left.dollars.toFixed(4),
    ...(model && { ACCEPTANCE_MODEL: model }),
  };
  const { code, output, cutOff } = await runProgram(program, { folder, input: message, env, milliseconds: left.milliseconds, timeIsUp: () => meter.timeIsUp() });
  const before = events.length;
  const { end, model: said, broken } = record(cutOff ? wholeLines(output) : output, events);
  meter.addModel("coach", said);
  const calls = events.slice(before).filter(({ kind }) => kind === "call").length;
  meter.addCoach({ turns: end?.num_turns, sessionDollars: end?.total_cost_usd }, calls);

  if (cutOff) meter.end("minutes");
  if (end?.subtype === "error_max_turns") meter.end("turns");
  if (end?.subtype === "error_max_budget_usd") meter.end("dollars");
  if (end && (end.is_error || end.subtype !== "success")) {
    // In the words of the program that starts Claude Code, which are fit for the Acceptance Report.
    if (end.subtype === STOPPED) throw new Error(`was stopped${end.result ? `: ${end.result}` : ""}`);
    // Claude Code's own can name the login or the machine, and the Acceptance Report is public.
    if (end.result) console.error(`The coach ended its turn with an error (${end.subtype}): ${end.result}`);
    throw new Error(`ended its turn with an error (${end.subtype})${end.result ? ". What it said is on the terminal" : ""}`);
  }
  if (broken) throw new Error("printed a line that isn't JSON");
  if (code !== 0) throw new Error(`ended with exit code ${code}`);
  if (!end) throw new Error("ended without saying that its turn was over");
}

/** What was printed without the last line, if it was cut off in the middle of it. */
const wholeLines = (output: string) => output.slice(0, output.lastIndexOf("\n") + 1);

/**
 * Adds what the printed lines say the coach did to `events`, and returns the
 * line that ended the turn, the model it named, and whether any line was
 * `broken`. The others count all the same: what they say was spent, was.
 */
function record(output: string, events: SessionEvent[]): { end?: z.infer<typeof result>; model?: string; broken: boolean } {
  const calls = new Map<string, SessionEvent & { kind: "call" }>();
  let end: z.infer<typeof result> | undefined;
  let model: string | undefined;
  let broken = false;
  for (const line of output.split("\n").filter((line) => line.trim() !== "")) {
    const printed = readLine(line);
    if (printed === undefined) broken = true;
    end = result.safeParse(printed).data ?? end;
    model = init.safeParse(printed).data?.model ?? model;
    const { type: from, message: { content: all = [] } = {} } = message.safeParse(printed).data ?? {};
    for (const content of all) {
      // Others, like thinking, aren't part of what the coach said or did.
      const { data } = block.safeParse(content);
      // Claude Code writes some of the user's messages itself.
      if (data?.type === "text" && from === "assistant") events.push({ kind: "coach", text: data.text });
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
  return { end, model, broken };
}

/** What the line says, or undefined if it isn't JSON. */
function readLine(line: string): unknown {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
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
