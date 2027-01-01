import { type ChildProcess, spawn } from "node:child_process";

export type Ran = {
  code: number | null;
  output: string;
  /** Whether its time was up before it ended. */
  cutOff: boolean;
};

/** How long a program that's asked to stop gets to say what it cost. */
const GRACE_MILLISECONDS = 5000;

/**
 * Runs `program` in `folder` with `input` on stdin, and returns what it
 * printed. It gets none of this process's environment but PATH and HOME, plus
 * `env`: the rest may name the real stores. What it prints on stderr goes to
 * the terminal and not into the Acceptance Report, which is public.
 *
 * After `milliseconds` it's asked to stop, and soon after that it's stopped
 * with everything it started. `timeIsUp` is called at once, and not only when
 * it has stopped.
 *
 * It mustn't block (`spawnSync`), because the server it talks to runs in this
 * process.
 */
export function runProgram(
  program: string,
  { folder, input, env = {}, milliseconds, timeIsUp }: { folder: string; input: string; env?: Record<string, string>; milliseconds?: number; timeIsUp?: () => void },
): Promise<Ran> {
  const { PATH, HOME } = process.env;
  return new Promise((resolve, reject) => {
    // In a process group of its own, so that what it starts can be stopped with it.
    const child = spawn(program, { cwd: folder, env: { PATH, HOME, ...env }, stdio: ["pipe", "pipe", "inherit"], detached: true });
    // Not to be left behind when the run is cut off.
    const stopAll = () => stopGroup(child);
    process.once("exit", stopAll);
    let cutOff = false;
    const timers: NodeJS.Timeout[] = [];
    if (milliseconds !== undefined) {
      const ask = () => {
        cutOff = true;
        timeIsUp?.();
        child.kill();
      };
      timers.push(setTimeout(ask, milliseconds), setTimeout(stopAll, milliseconds + GRACE_MILLISECONDS));
    }
    const over = () => {
      process.off("exit", stopAll);
      for (const timer of timers) clearTimeout(timer);
    };
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (data: string) => (output += data));
    // Whether it wants its input is up to the program.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    child.once("error", (error: NodeJS.ErrnoException) => {
      over();
      reject(new Error(`couldn't be started (${error.code})`));
    });
    child.once("close", (code) => {
      over();
      resolve({ code, output, cutOff });
    });
  });
}

/** Stops a program that leads a process group, and everything it started. */
function stopGroup({ pid }: ChildProcess): void {
  if (pid === undefined) return;
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    // It has ended already.
  }
}
