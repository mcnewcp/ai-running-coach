// A stand-in for Claude Code, so that the programs that start it can be
// tested with no login and no spend.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { program } from "./stand-ins";
import { temporaryFolder } from "./temporary-folder";

/** What it does each time it's started: says something and ends, with `init` and `result` over what those lines would hold. */
export type Answer = {
  says?: string;
  init?: Record<string, unknown>;
  result?: Record<string, unknown>;
  /** Says this and then goes on until it's interrupted. */
  waits?: string;
};

export type Call = { args: string[]; env: Record<string, string>; cwd: string; input: string };

/** A `claude` that gives `answers` in turn. `path` is a PATH with it first, and `calls` is how it was started so far. */
export function claudeStandIn(answers: Answer[]): { path: string; calls(): Call[] } {
  const folder = temporaryFolder("claude");
  writeFileSync(join(folder, "answers.json"), JSON.stringify(answers));
  writeFileSync(join(folder, "calls"), "");
  program(folder, "claude", `exec "${process.execPath}" "${join(import.meta.dirname, "claude-command.mjs")}" "${folder}" "$@"`);
  return {
    path: `${folder}:${process.env.PATH}`,
    calls: () => readFileSync(join(folder, "calls"), "utf8").trimEnd().split("\n").filter(Boolean).map((line) => JSON.parse(line) as Call),
  };
}

/** What follows `name` in a command line. */
export const option = ({ args }: Call, name: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
