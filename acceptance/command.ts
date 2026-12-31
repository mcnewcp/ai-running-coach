import { spawn } from "node:child_process";

/**
 * Runs `program` in `folder` with `input` on stdin, and returns what it
 * printed. It gets none of this process's environment but PATH and HOME, plus
 * `env`: the rest may name the real stores. What it prints on stderr goes to
 * the terminal and not into the Walkthrough, which is public.
 *
 * It mustn't block (`spawnSync`), because the server it talks to runs in this
 * process.
 */
export function runProgram(
  program: string,
  { folder, input, env = {} }: { folder: string; input: string; env?: Record<string, string> },
): Promise<{ code: number | null; output: string }> {
  const { PATH, HOME } = process.env;
  return new Promise((resolve, reject) => {
    const child = spawn(program, { cwd: folder, env: { PATH, HOME, ...env }, stdio: ["pipe", "pipe", "inherit"] });
    // Not to be left behind when the run is cut off.
    const kill = () => child.kill();
    process.once("exit", kill);
    let output = "";
    child.stdout.setEncoding("utf8").on("data", (data: string) => (output += data));
    // Whether it wants its input is up to the program.
    child.stdin.on("error", () => {});
    child.stdin.end(input);
    child.once("error", (error: NodeJS.ErrnoException) => {
      process.off("exit", kill);
      reject(new Error(`couldn't be started (${error.code})`));
    });
    child.once("close", (code) => {
      process.off("exit", kill);
      resolve({ code, output });
    });
  });
}
