// One coaching session between the coach under test and the simulated runner.
import { randomUUID } from "node:crypto";
import { coachTurn } from "./coach";
import { runnerSays } from "./runner";
import type { Brief } from "./scenario";
import type { ThrowawayServer, ToolResult } from "./throwaway";

/** What happened in a session, in order. */
export type SessionEvent =
  | { kind: "runner"; text: string }
  | { kind: "coach"; text: string }
  /**
   * `ofServer` tells the server's tools from those the session itself has, and
   * `tool` is the server's own name for one of its. The result is null if none
   * came back.
   */
  | { kind: "call"; ofServer: boolean; tool: string; args: Record<string, unknown>; result: ToolResult | null };

/** A line of the conversation as the runner saw it, which has no tool calls. */
export type Spoken = { speaker: "runner" | "coach"; text: string };

export const conversationOf = (events: SessionEvent[]): Spoken[] =>
  events.flatMap((event) => (event.kind === "call" ? [] : [{ speaker: event.kind, text: event.text }]));

export type Players = { coach: string; runner: string };

/**
 * Has the runner and the coach talk until the runner is done. All that
 * happens is added to `events` as it does, so that a session that breaks off
 * can still be read.
 */
export async function holdSession(brief: Brief, { coach, runner }: Players, server: ThrowawayServer, events: SessionEvent[]): Promise<void> {
  const session = randomUUID();
  const folders = { coach: server.folder("coach"), runner: server.folder("runner") };
  for (let turn = 1; ; turn++) {
    const message = await naming("runner", runnerSays(runner, folders.runner, brief, conversationOf(events)));
    if (message === null) break;
    events.push({ kind: "runner", text: message });
    await naming("coach", coachTurn({ program: coach, folder: folders.coach, server: server.url, session, turn, message }, events));
  }
  if (events.length === 0) throw new Error("The runner was done before saying anything.");
}

async function naming<T>(who: string, work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    throw new Error(`The session broke off: the ${who} ${(error as Error).message}.`, { cause: error });
  }
}
