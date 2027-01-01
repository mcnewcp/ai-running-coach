// One coaching session between the coach under test and the simulated runner.
import { randomUUID } from "node:crypto";
import { coachTurn } from "./coach";
import { LimitReached, type Meter } from "./limits";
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

/** The programs that play the coach and the runner, and the models they're to use if not their own choice. */
export type Players = { coach: string; runner: string; coachModel?: string; runnerModel?: string };

/**
 * Has the runner and the coach talk until the runner is done. All that
 * happens is added to `events` as it does, and what it takes to `meter`, so
 * that a session that breaks off can still be read. It breaks off when the
 * meter has reached a limit.
 */
export async function holdSession(brief: Brief, players: Players, server: ThrowawayServer, meter: Meter, events: SessionEvent[]): Promise<void> {
  const session = randomUUID();
  const coach = { program: players.coach, folder: server.folder("coach"), server: server.url, session, model: players.coachModel };
  const runner = { player: "runner" as const, program: players.runner, folder: server.folder("runner"), model: players.runnerModel };
  for (let turn = 1; ; turn++) {
    meter.check();
    const message = await naming("runner", runnerSays(runner, brief, conversationOf(events), meter));
    meter.check();
    if (message === null) break;
    events.push({ kind: "runner", text: message });
    if (meter.left.turns <= 0) meter.end("turns");
    await naming("coach", coachTurn({ ...coach, turn, message }, meter, events));
  }
  if (events.length === 0) throw new Error("The runner was done before saying anything.");
}

async function naming<T>(who: string, work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof LimitReached) throw error;
    throw new Error(`The session broke off: the ${who} ${(error as Error).message}.`, { cause: error });
  }
}
