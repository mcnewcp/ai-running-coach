// Stand-ins for the coach and the runner of an Acceptance Run, which need a
// Claude login and cost tokens. Together they replay one recorded session. The
// coach's tool calls are real ones, against the server the run started, and
// what it prints is in the shape Claude Code's stream-json has.
import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { temporaryFolder } from "./temporary-folder";

/**
 * In a recorded `write_document`, the version the coach last saw of the
 * document: from reading it, or from a write or a conflict, in the same turn.
 */
export const AS_LAST_SEEN = "<as last seen>";

/** What the runner says, and all the coach does until it's the runner's turn again. */
export type Turn = { runner: string; coach: CoachStep[] };
type CoachStep = { says: string } | { calls: string; with?: Record<string, unknown> };

/**
 * The programs that replay `recording`. Each fails if the other says anything
 * but what was recorded, and the runner is done when the recording is.
 */
export function replaying(recording: Turn[]): { coach: string; runner: string } {
  const folder = temporaryFolder("stand-ins");
  const file = join(folder, "recording.json");
  writeFileSync(file, JSON.stringify(recording));
  const standIn = (name: string) =>
    program(folder, name, `exec "${process.execPath}" "${join(import.meta.dirname, `${name}-command.mjs`)}" "${file}"`);
  return { coach: standIn("coach"), runner: standIn("runner") };
}

/** A program that runs the shell line `script`, for a coach or a runner that goes wrong. */
export const shell = (script: string): string => program(temporaryFolder("stand-in"), "program", script);

function program(folder: string, name: string, script: string): string {
  const file = join(folder, name);
  writeFileSync(file, `#!/bin/sh\n${script}\n`);
  chmodSync(file, 0o755);
  return file;
}
