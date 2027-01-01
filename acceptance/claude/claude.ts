// Starts a Claude Code session behind the fence, and checks that it holds.
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { ENVIRONMENT, leaks, type Has } from "./fence.ts";

export type Session = {
  args: string[];
  folder: string;
  input: string;
  /** What the session is to have. More than that, or less, and it's stopped. */
  has: Has;
  /** Added to the environment every session has. */
  env?: Record<string, string>;
};

/** A session that was stopped, never started or came to nothing. The message goes into the Acceptance Report, which is public. */
export class Stopped extends Error {
  /** What the session cost all the same, and the model it was on, if it said so. */
  readonly took: { dollars?: number; model?: string };

  constructor(message: string, took: Stopped["took"] = {}) {
    super(message);
    this.took = took;
  }
}

/**
 * Runs `claude` and hands every line it prints to `onLine`. Returns its exit
 * code. It's stopped as soon as it says that it started with anything it
 * isn't to have. When this process is asked to stop, Claude Code is
 * interrupted, which lets it still say what the session cost.
 */
export async function claude({ args, folder, input, has, env }: Session, onLine: (line: string) => void): Promise<number | null> {
  const { PATH, HOME } = process.env;
  const child = spawn("claude", args, { cwd: folder, env: { PATH, HOME, ...ENVIRONMENT, ...env }, stdio: ["pipe", "pipe", "inherit"] });
  const interrupt = () => child.kill("SIGINT");
  process.on("SIGTERM", interrupt);
  const ended = new Promise<number | null>((resolve, reject) => {
    child.once("error", (error: NodeJS.ErrnoException) => reject(new Stopped(`Claude Code couldn't be started (${error.code})`)));
    child.once("close", resolve);
  });
  // Handled below, but it can fail before that.
  ended.catch(() => {});
  child.stdin.on("error", () => {});
  child.stdin.end(input);

  let started = false;
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const event = parsed(line);
      if (event?.type === "system" && event.subtype === "init") {
        const found = leaks(event, has);
        if (found.length > 0) throw new Stopped(`Claude Code didn't start with just what it's to have: ${found.join(", ")}`);
        started = true;
      } else if (!started && (event?.type === "assistant" || event?.type === "user")) {
        throw new Stopped("Claude Code didn't say what it started with");
      }
      onLine(line);
    }
    return await ended;
  } catch (error) {
    child.kill("SIGKILL");
    throw error;
  } finally {
    process.off("SIGTERM", interrupt);
  }
}

function parsed(line: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}
