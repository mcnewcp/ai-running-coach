// What a scenario takes, and the limits that end it, with stand-ins for the
// coach and the runner.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { expectationSchema } from "../acceptance/expectations";
import { LIMITS } from "../acceptance/limits";
import { acceptanceRun, type RunOptions, type ScenarioRun } from "../acceptance/run";
import { readScenarios } from "../acceptance/scenario";
import { walkthrough } from "../acceptance/walkthrough";
import { replaying, shell, type Turn } from "./stand-ins";
import { temporaryFolder } from "./temporary-folder";

const TRACER = "run-with-its-shoe";
const recording = JSON.parse(readFileSync(join(import.meta.dirname, `fixtures/sessions/${TRACER}.json`), "utf8")) as Turn[];

/** Runs the tracer scenario, by default with its recorded session. */
async function run(options: Partial<Omit<RunOptions, "limits">> & { limits?: Partial<typeof LIMITS> } = {}) {
  const limits = { turns: 60, minutes: 15, dollars: 3, ...options.limits };
  const runs = await acceptanceRun(readScenarios([TRACER]), { ...replaying(recording), temporary: temporaryFolder("run"), configured: [], ...options, limits });
  return { ...runs[0]!, walkthrough: walkthrough(runs) };
}

afterEach(() => void vi.restoreAllMocks());

/**
 * Has the time of a scenario be up as soon as the file is there that this
 * returns the path of, however long the machine takes until then. A program
 * makes it when it's where it's to be stopped. Only what waits for the usual 15
 * minutes is brought forward, and what was to come some seconds after still
 * does.
 */
function timeIsUpWith(): string {
  const file = join(temporaryFolder("time"), "up");
  const wait = globalThis.setTimeout;
  let limit: number | undefined;
  vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, milliseconds = 0, ...more: []) => {
    if (milliseconds < 10 * 60_000) return wait(run, milliseconds, ...more);
    const after = milliseconds - (limit ??= milliseconds);
    const poll = setInterval(() => {
      if (!existsSync(file)) return;
      clearInterval(poll);
      wait(run, after);
    }, 20);
    return poll;
  }) as typeof setTimeout);
  return file;
}

/** A program that prints one line, and then does what `then` says. */
const printing = (line: object, then = "") => shell(`cat > /dev/null\ncat <<'END'\n${JSON.stringify(line)}\nEND\n${then}`);

describe("what a scenario takes", () => {
  it("is in the Walkthrough: its cost, turns and duration, and the coach's model", async () => {
    // The coach is started twice, for 5 cents and a call and a reply each. The runner is asked 3 times, for a cent.
    const outcome = await run();
    expect(outcome.usage).toEqual({ cost: expect.closeTo(0.13), turns: 4, seconds: expect.any(Number), models: { coach: "stand-in-coach" } });
    expect(outcome.walkthrough).toMatch(/\| ✅ Passed .*\| \$0\.13 \| 4 \| (under )?\d+s \|/);
    expect(outcome.walkthrough).toContain("the coach was stand-in-coach");
  });

  it("is at least so much, if a program ended without saying what it took", async () => {
    const call = { type: "assistant", message: { content: [{ type: "tool_use", id: "1", name: "mcp__ai-running-coach__today", input: {} }] } };
    const outcome = await run({ coach: printing(call, "exit 3") });
    expect(outcome.walkthrough).toContain("| at least $0.01 | at least 1 |");
  });

  /** The recorded coach, but for its last turn: then it prints `result`. */
  const endingWith = (result: object) => {
    const { coach } = replaying(recording);
    return shell(`[ "$ACCEPTANCE_TURN" = 2 ] || exec "${coach}"\ncat > /dev/null\necho '${JSON.stringify({ type: "result", ...result })}'`);
  };

  it("never goes down: what the coach said that its session cost stays, if it ends with less", async () => {
    const outcome = await run({ coach: endingWith({ subtype: "error_during_execution", is_error: true, num_turns: 0, total_cost_usd: 0 }) });
    expect(outcome.problem).toContain("error_during_execution");
    expect(outcome.usage).toMatchObject({ cost: expect.closeTo(0.07), turns: 2, atLeast: true });
  });

  it("counts what the coach does say, if it leaves out the other", async () => {
    expect((await run({ coach: endingWith({ subtype: "success", is_error: false, num_turns: 7 }) })).usage).toMatchObject({ cost: expect.closeTo(0.08), turns: 9, atLeast: true });
    expect((await run({ coach: endingWith({ subtype: "success", is_error: false, total_cost_usd: 0.4 }) })).usage).toMatchObject({ cost: expect.closeTo(0.43), turns: 2, atLeast: true });
  });

  it("counts what the coach said around a line that isn't JSON, which still ends the scenario", async () => {
    const init = { type: "system", subtype: "init", model: "claude-some-model" };
    const call = { type: "assistant", message: { content: [{ type: "tool_use", id: "1", name: "mcp__ai-running-coach__today", input: {} }] } };
    const end = { type: "result", subtype: "success", is_error: false, num_turns: 2, total_cost_usd: 0.4 };
    const outcome = await run({ coach: printing(init, `echo 'Warning: something'\necho '${JSON.stringify(call)}'\necho '${JSON.stringify(end)}'`) });
    expect(outcome.problem).toBe("The session broke off: the coach printed a line that isn't JSON.");
    expect(outcome.usage).toEqual({ cost: expect.closeTo(0.41), turns: 2, seconds: expect.any(Number), models: { coach: "claude-some-model" } });
    expect(outcome.session.at(-1)).toMatchObject({ kind: "call", tool: "today" });
  });

  it.each([
    ["didn't say what an answer cost", { says: "Hi!" }, "", { cost: null, atLeast: true }],
    ["said it, but ended with an error", { says: "Hi!", dollars: 0.25 }, "exit 3", { cost: 0.25 }],
    ["said it, but nothing else that's of use", { hello: "Hi!", dollars: 0.25 }, "", { cost: 0.25 }],
    ["said that it cost less than nothing", { says: "Hi!", dollars: -1 }, "", { cost: null, atLeast: true }],
  ])("has all that's known if the runner %s", async (_, line, then, usage) => {
    const outcome = await run({ runner: printing(line, then), coach: printing({ type: "result", subtype: "success", is_error: false, num_turns: 1, total_cost_usd: 0 }), limits: { turns: 1 } });
    expect(outcome.usage).toMatchObject(usage);
    expect(outcome.usage.atLeast ?? false).toBe("atLeast" in usage);
  });
});

describe("a limit", () => {
  it.each([
    ["turns", { turns: 2 }, "The scenario reached its turn limit (2 turns)."],
    ["spending", { dollars: 0.05 }, "The scenario reached its spending limit ($0.05)."],
  ])("on %s ends the scenario, fails it, and is named in the Walkthrough", async (_, limits, problem) => {
    const outcome = await run({ limits });
    expect(outcome).toMatchObject({ verdict: "failed", problem });
    expect(outcome.walkthrough).toContain(problem);
    // The recording has three.
    expect(outcome.session.filter(({ kind }) => kind === "coach")).toHaveLength(1);
  });

  it("isn't reached by a scenario that takes just that many turns", async () => {
    expect(await run({ limits: { turns: 4 } })).toMatchObject({ verdict: "passed", problem: null });
  });

  it("on time stops the coach where it is, with all it started, and keeps what it did", async () => {
    const said = { type: "assistant", message: { content: [{ type: "text", text: "One moment." }] } };
    // Claude Code says so in the runner's place when it's interrupted.
    const interrupted = { type: "user", message: { content: [{ type: "text", text: "[Request interrupted by user]" }] } };
    const pids = join(temporaryFolder("pids"), "pids");
    const coach = printing(said, `echo '${JSON.stringify(interrupted)}'\nprintf '{"type":"assi'\nsleep 600 &\necho "$$ $!" > "${pids}"\ntouch "${timeIsUpWith()}"\nsleep 600`);
    const outcome = await run({ coach });
    expect(outcome).toMatchObject({ verdict: "failed", problem: "The scenario reached its time limit (15 minutes)." });
    expect(outcome.session.at(-1)).toEqual({ kind: "coach", text: "One moment." });
    for (const pid of readFileSync(pids, "utf8").trim().split(" ")) await vi.waitFor(() => expect(() => process.kill(Number(pid), 0)).toThrow("ESRCH"), 15_000);
  });

  it("on time is known as soon as it's reached, also if the run is broken off before the coach has stopped", async () => {
    const stopping = join(temporaryFolder("stopping"), "stopping");
    const coach = shell(`trap 'touch "${stopping}"' TERM\ntouch "${timeIsUpWith()}"\nwhile :; do sleep 0.1; done`);
    let brokenOff: ScenarioRun | undefined;
    const ended = run({
      coach,
      begun: (soFar) => void vi.waitFor(() => { expect(existsSync(stopping)).toBe(true); brokenOff = soFar("a signal"); }, 30_000),
    });
    await vi.waitFor(() => expect(brokenOff).toBeDefined(), 30_000);
    expect(brokenOff!.problem).toBe("The scenario reached its time limit (15 minutes). After that, the Acceptance Run was cut off.");
    await ended;
  });

  it("on time stops the runner too", async () => {
    const outcome = await run({ runner: shell(`touch "${timeIsUpWith()}"; exec sleep 600`) });
    expect(outcome.problem).toBe("The scenario reached its time limit (15 minutes).");
  });

  it.each([
    ["error_max_turns", "turn limit (60 turns)"],
    ["error_max_budget_usd", "spending limit ($3.00)"],
  ])("is also reached when Claude Code ends with %s", async (subtype, limit) => {
    const outcome = await run({ coach: printing({ type: "result", subtype, is_error: true, num_turns: 5, total_cost_usd: 1.5 }, "exit 1") });
    expect(outcome.problem).toBe(`The scenario reached its ${limit}.`);
    expect(outcome.usage).toMatchObject({ turns: 5, cost: expect.closeTo(1.51) });
  });

  it("is also reached when the runner is out of money", async () => {
    const outcome = await run({ runner: printing({ outOf: "dollars", dollars: 0.5 }) });
    expect(outcome.problem).toBe("The scenario reached its spending limit ($3.00).");
  });

  describe("while the judge decides", () => {
    const scenario = () => ({ ...readScenarios([TRACER])[0]!, expectations: [expectationSchema.parse({ conversation: "The coach said it's recorded." })] });
    const judging = async (judge: string, limits: Partial<typeof LIMITS> = {}) => {
      const options = { ...replaying(recording), judge, temporary: temporaryFolder("run"), configured: [], limits: { turns: 60, minutes: 15, dollars: 3, ...limits } };
      const runs = await acceptanceRun([scenario()], options);
      return { ...runs[0]!, walkthrough: walkthrough(runs) };
    };
    const verdict = { verdict: "passed", quote: "It's recorded" };

    it("counts what the judge costs too", async () => {
      expect(await judging(printing({ ...verdict, dollars: 0.5 }))).toMatchObject({ verdict: "passed", usage: { cost: expect.closeTo(0.63) } });
    });

    it.each([
      ["gives a verdict there isn't", { verdict: "maybe", dollars: 0.5 }, { cost: expect.closeTo(0.63) }, false],
      ["doesn't say what its verdict cost", verdict, { cost: expect.closeTo(0.13) }, true],
    ])("counts all that's known if the judge %s", async (_, line, usage, atLeast) => {
      const outcome = await judging(printing(line));
      expect(outcome.usage).toMatchObject(usage);
      expect(outcome.usage.atLeast ?? false).toBe(atLeast);
    });

    it.each([
      ["has no money left", () => printing({ outOf: "dollars", dollars: 0.5 }), {}, "spending limit ($3.00)"],
      ["would go over", () => printing(verdict), { dollars: 0.13 }, "spending limit ($0.13)"],
      ["takes too long", () => shell(`touch "${timeIsUpWith()}"; exec sleep 600`), {}, "time limit (15 minutes)"],
    ])("fails the scenario if the judge %s, and leaves the expectation unclear", async (_, judge, limits, limit) => {
      const outcome = await judging(judge(), limits);
      expect(outcome).toMatchObject({ verdict: "failed", problem: `The scenario reached its ${limit}.`, findings: [{ finding: { verdict: "unclear" } }] });
    });
  });

  it("is told to both programs as what's left of it", async () => {
    const file = join(temporaryFolder("left"), "left");
    const note = (who: string) => `echo "${who} $ACCEPTANCE_TURNS_LEFT $ACCEPTANCE_DOLLARS_LEFT" >> '${file}'`;
    await run({
      runner: printing({ says: "Hi!", dollars: 0.5 }, note("runner")),
      coach: printing({ type: "result", subtype: "success", is_error: false, num_turns: 10, total_cost_usd: 1 }, note("coach")),
      limits: { turns: 20 },
    });
    // What the coach says it cost is for the whole session, and so doesn't add up.
    expect(readFileSync(file, "utf8").trimEnd().split("\n")).toEqual(["runner  3.0000", "coach 20 2.5000", "runner  1.5000", "coach 10 1.0000", "runner  1.0000"]);
  });
});
