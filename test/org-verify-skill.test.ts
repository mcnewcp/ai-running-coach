// The `org-verify` skill tells an agent which command plays the Acceptance
// Scenarios and where the Acceptance Report is. An Acceptance Run costs money, so
// nobody would notice in CI if the command changed underneath it. These tests
// ask the command itself, and play nothing.
import { spawnSync } from "node:child_process";
import { accessSync, constants, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const skill = readFileSync(join(root, ".claude/skills/org-verify/SKILL.md"), "utf8");

/** What the command does with `args`, when it's also asked for its help: it reads them all first, and plays nothing. */
const help = (args: string[]) =>
  spawnSync(process.execPath, ["--import", "tsx", "acceptance/main.ts", ...args, "--help"], { cwd: root, encoding: "utf8" });

/** The arguments of each `npm run acceptance` in the skill's code blocks. */
const commands = [...skill.matchAll(/^ *```sh\n([^]*?)^ *```/gm)]
  .flatMap(([, block]) => block!.split("\n"))
  .flatMap((line) => /npm run acceptance -- (.+)$/.exec(line)?.[1] ?? [])
  .map((args) => args.trim().split(/\s+/));

describe("the org-verify skill", () => {
  it("gives a command that `npm run acceptance` accepts", () => {
    expect(commands).not.toEqual([]);
    for (const args of commands) {
      const { status, stderr } = help(args);
      expect(stderr).toBe("");
      expect(status).toBe(0);
    }
  });

  it("names a program for the coach, the runner and the judge that can be started", () => {
    for (const args of commands) {
      for (const player of ["--coach", "--runner", "--judge"]) {
        expect(args).toContain(player);
        accessSync(join(root, args[args.indexOf(player) + 1]!), constants.X_OK);
      }
    }
  });

  it("looks for the Acceptance Report where the command writes it, and for the Walkthrough only beside it", () => {
    const { stdout } = help([]);
    const [report] = /\.scratch\/\S+\.md/.exec(stdout)!;
    const [, walkthrough] = /written beside it, as (\S+\.md)/.exec(stdout)!;
    const named = new Set(skill.match(/\.scratch\/[^\s`]+\.md/g));
    expect(named).toContain(report);
    expect([...named].filter((path) => path !== report)).toEqual([...named].filter((path) => path === join(dirname(report), walkthrough!)));
  });
});
