// The warning that the coach's login is about to end: what the hook in the
// coach's VM (service/vm/login-expiry) tells the coach at each message.
import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { temporaryFolder } from "./temporary-folder";

const HOOK = join(import.meta.dirname, "../service/vm/login-expiry");
const DAY = 24 * 60 * 60 * 1000;

/** Runs the hook for a login file with this content, or none. */
function hook(credentials: string | null, ...args: string[]): { output: string; code: number | null } {
  const home = temporaryFolder("login");
  mkdirSync(join(home, ".claude"));
  if (credentials !== null) writeFileSync(join(home, ".claude/.credentials.json"), credentials);
  const { stdout, stderr, status } = spawnSync(HOOK, args, { env: { PATH: process.env.PATH, HOME: home, TZ: "UTC" }, encoding: "utf8" });
  expect(stderr).toBe("");
  return { output: stdout, code: status };
}

/** The login file as Claude Code writes it, for a login that ends then. */
const endingAt = (end: number) =>
  JSON.stringify({ claudeAiOauth: { accessToken: "synthetic", refreshToken: "synthetic", expiresAt: end - 20 * DAY, refreshTokenExpiresAt: end, scopes: [] } });

describe("the login warning", () => {
  it("says nothing while the login has more than 7 days to go", () => {
    expect(hook(endingAt(Date.now() + 7 * DAY + 60_000))).toEqual({ output: "", code: 0 });
  });

  it("has the coach tell the runner, with the date and what to do, from 7 days before the end", () => {
    const end = Date.now() + 7 * DAY - 60_000;
    const { output, code } = hook(endingAt(end));
    const date = new Intl.DateTimeFormat("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }).format(end);
    expect(output).toContain(date);
    expect(output).toMatch(/Tell them/);
    expect(output).toMatch(/coach vm login/);
    // Anything else would hold the message back.
    expect(code).toBe(0);
  });

  it("reads a login file that's laid out over several lines", () => {
    const { output } = hook(JSON.stringify(JSON.parse(endingAt(Date.now() + DAY)), null, 2));
    expect(output).toMatch(/Tell them/);
  });

  it.each([["there's no login file", null], ["the login file doesn't say", "{}"]])("doesn't keep quiet when %s", (_, credentials) => {
    const { output, code } = hook(credentials);
    expect(output).toMatch(/couldn't be read.*Tell the runner/);
    expect(code).toBe(0);
  });

  it("gives the date for coach vm status", () => {
    expect(hook(endingAt(Date.UTC(2031, 3, 5, 12)), "--date")).toEqual({ output: "2031-04-05\n", code: 0 });
    expect(hook("{}", "--date")).toEqual({ output: "", code: 1 });
  });
});
