// What `coach vm` asks of Incus. The runner's user is in Incus's admin group, so it needs no sudo.
import { spawnSync } from "node:child_process";
import { Problem } from "./config.ts";

type Options = {
  /** What to give it on stdin. */
  input?: string | Buffer;
};

type Outcome = { code: number; output: string; errors: string };

/** Runs an `incus` command and returns how it went. */
export function tryIncus(args: string[], { input = "" }: Options = {}): Outcome {
  // It always gets a stdin that ends: `incus create` reads a definition from one, and would wait for it.
  const { error, status, stdout, stderr } = spawnSync("incus", args, { encoding: "utf8", input, maxBuffer: 64 * 1024 * 1024 });
  if (error) throw new Problem(`Incus couldn't be run: ${error.message}`);
  return { code: status ?? 1, output: stdout.trim(), errors: stderr.trim() };
}

/** Runs an `incus` command and returns what it prints. Fails if it does. */
export function incus(args: string[], options?: Options): string {
  const { code, output, errors } = tryIncus(args, options);
  if (code !== 0) throw new Problem(`This failed: incus ${args.join(" ")}\n${errors || output}`);
  return output;
}

/** Runs an `incus` command in the runner's terminal, and returns its exit code. */
export function incusInTerminal(args: string[]): number {
  const { error, status } = spawnSync("incus", args, { stdio: "inherit" });
  if (error) throw new Problem(`Incus couldn't be run: ${error.message}`);
  return status ?? 1;
}
