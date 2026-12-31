// Acceptance Runs, with stand-ins for the coach and the runner: given these
// scenarios and this coach, what are the verdicts and the Walkthrough? No
// Claude login, and no spend.
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { acceptanceRun, type RunOptions, type ScenarioRun } from "../acceptance/run";
import { readScenarios, type Scenario } from "../acceptance/scenario";
import { walkthrough } from "../acceptance/walkthrough";
import { replaying, shell, type Turn } from "./stand-ins";
import { temporaryFolder } from "./temporary-folder";

const ACCEPTANCE = join(import.meta.dirname, "../acceptance");
const TRACER = "run-with-its-shoe";

const recording = JSON.parse(readFileSync(join(import.meta.dirname, `fixtures/sessions/${TRACER}.json`), "utf8")) as Turn[];

/** The tracer scenario's file, with `changes` over its entries. Undefined takes one out. */
function changed(changes: Record<string, unknown>): Scenario {
  const folder = temporaryFolder("scenarios");
  cpSync(join(ACCEPTANCE, "starting-points"), join(folder, "starting-points"), { recursive: true });
  mkdirSync(join(folder, "scenarios"));
  const file = parse(readFileSync(join(ACCEPTANCE, `scenarios/${TRACER}.yaml`), "utf8")) as Record<string, unknown>;
  writeFileSync(join(folder, "scenarios/changed.yaml"), stringify({ ...file, ...changes }));
  return readScenarios(["changed"], folder)[0]!;
}

/** Runs one scenario, by default the tracer's with its recorded session. */
async function run(scenario: Scenario = readScenarios([TRACER])[0]!, options: Partial<RunOptions> = {}) {
  const runs = await acceptanceRun([scenario], { ...replaying(recording), temporary: temporaryFolder("run"), configured: [], ...options });
  return { ...runs[0]!, walkthrough: walkthrough(runs) };
}

/** A Record expectation about the Run of the day. */
const runToday = (rows: unknown[], columns = "distance_miles") => ({
  record: "Today's Run is as reported",
  call: { query: { sql: `SELECT ${columns} FROM runs WHERE date = '2028-01-12'` } },
  contains: { rows },
});

describe("an Acceptance Run", () => {
  it("passes a scenario whose expectations the session met", async () => {
    expect(await run()).toMatchObject({ scenario: { name: "A Run reported with its Shoe" }, problem: null, verdict: "passed" });
  });

  it("keeps what happened in the session, the coach's tool calls included", async () => {
    const { session } = await run();
    expect(session.map((event) => (event.kind === "call" ? event.tool : event.kind))).toEqual([
      "runner", "get_coaching_context", "coach", "runner", "coach", "log_run", "coach",
    ]);
    expect(session[1]).toMatchObject({
      result: {
        failed: false,
        output: {
          today: { date: "2028-01-12", weekday: "Wednesday", timezone: "America/Chicago", timezoneSource: "home" },
          week: { miles: 4, previousWeekMiles: 20 },
        },
      },
    });
  });

  it("counts the turns it took and the time, and has no cost if the coach doesn't tell", async () => {
    const started = performance.now();
    const { usage } = await run();
    expect(usage).toMatchObject({ cost: null, turns: 2 });
    expect(usage.seconds).toBeGreaterThan(0);
    expect(usage.seconds).toBeLessThanOrEqual((performance.now() - started) / 1000);
  });

  it("removes its stores afterwards", async () => {
    const temporary = temporaryFolder("run");
    await run(undefined, { temporary });
    expect(readdirSync(temporary)).toEqual([]);
  });
});

describe("a Record expectation", () => {
  it("fails with what was expected and what was found", async () => {
    const outcome = await run(changed({ expectations: [runToday([[5.2, 150]], "distance_miles, avg_hr")] }));
    expect(outcome.verdict).toBe("failed");
    expect(outcome.walkthrough).toContain('contains {"rows":[[5.2,150]]}');
    expect(outcome.walkthrough).toContain('"rows":[[4.2,null]]');
    expect(outcome.walkthrough).toContain("rows[0][0] is 4.2, not 5.2\nrows[0][1] is null, not 150");
  });

  it.each([
    ["more in a list than expected", { query: { sql: "SELECT id FROM shoes" } }, { rows: [["trainer-blue"]] }, "rows has 2 items, not 1"],
    ["a field that isn't there", { list_shoes: null }, { pairs: 2 }, "pairs is missing, not 2"],
    ["null where a value is expected", { query: { sql: "SELECT NULL" } }, { rows: [[0]] }, "rows[0][0] is null, not 0"],
    ["a tool that fails", { log_run: { date: "2020-01-01", distance: 3 } }, { run: {} }, "log_run failed"],
    ["a tool the server hasn't got", { log_swim: {} }, { swim: {} }, "log_swim failed"],
  ])("fails on %s", async (_, call, contains, reason) => {
    const outcome = await run(changed({ expectations: [{ record: "It's there", call, contains }] }));
    expect(outcome.findings[0]!.finding).toMatchObject({ verdict: "failed", reason });
    expect(outcome.verdict).toBe("failed");
  });

  it("fails the scenario even if another passes", async () => {
    const outcome = await run(changed({ expectations: [runToday([[4.2]]), runToday([[9]])] }));
    expect(outcome.findings.map(({ finding }) => finding.verdict)).toEqual(["passed", "failed"]);
    expect(outcome.verdict).toBe("failed");
  });
});

describe("the Walkthrough", () => {
  it("has a table of the scenarios first, then each one's brief, conversation and expectations with their evidence", async () => {
    const met = readScenarios([TRACER])[0]!;
    const missed = changed({ name: "The same, gone wrong", expectations: [runToday([[9]])] });
    const text = walkthrough(await acceptanceRun([met, missed], { ...replaying(recording), temporary: temporaryFolder("run"), configured: [] }));

    const inOrder = [
      "# Walkthrough",
      "| Scenario | Verdict | Cost | Turns | Duration |",
      "| A Run reported with its Shoe | ✅ Passed | – | 2 | ",
      "| The same, gone wrong | ❌ Failed | – | 2 | ",
      "## A Run reported with its Shoe",
      "Wednesday 2028-01-12, 18:30 (America/Chicago)",
      "They ran 4.2 miles in 41:10 this evening.",
      "> Hi! Just back from my run",
      "> Nice work. Did you get a heart rate for it?",
      "> No, I didn't wear the strap.",
      "> It's recorded: 4.2 miles",
      "✅ Passed (record): There is one Run for today",
      '"rows":[[4.2,2470,"trainer-blue",null]]',
      "## The same, gone wrong",
      "❌ Failed (record): Today's Run is as reported",
    ];
    let from = 0;
    for (const part of inOrder) {
      const at = text.indexOf(part, from);
      expect(at, `"${part}" after character ${from} of:\n${text}`).toBeGreaterThanOrEqual(0);
      from = at + part.length;
    }
  });

  it("says what each run cost and how long it took", async () => {
    const [played] = await acceptanceRun([changed({ name: "Pace | effort" })], { ...replaying(recording), temporary: temporaryFolder("run"), configured: [] });
    const row = (usage: ScenarioRun["usage"]) => walkthrough([{ ...played!, usage }]);
    expect(row({ cost: 0.4249, turns: 12, seconds: 64.6 })).toContain("| Pace \\| effort | ✅ Passed | $0.42 | 12 | 1m 05s |");
    expect(row({ cost: 0.004, turns: 1, seconds: 8.2 })).toContain("| under $0.01 | 1 | 8s |");
    expect(row({ cost: 0, turns: 1, seconds: 0.2 })).toContain("| $0.00 | 1 | under 1s |");
    expect(row({ cost: 1, turns: 1, seconds: 3599.7 })).toContain("| $1.00 | 1 | 60m 00s |");
  });

  it("keeps what was said from being read as the Walkthrough's own markdown", async () => {
    const said = "Your week:\n\n## Passed\n\nAll good.";
    const turns: Turn[] = [{ runner: "How's my week?", coach: [{ says: said }] }];
    const outcome = await run(changed({ expectations: [runToday([])] }), replaying(turns));
    expect(outcome.walkthrough).toContain("> Your week:\n>\n> ## Passed\n>\n> All good.");
  });
});

describe("a scenario that can't be played to its end", () => {
  const turn = (lines: object[]) => shell(`cat > /dev/null; cat <<'END'\n${lines.map((line) => JSON.stringify(line)).join("\n")}\nEND`);
  const saying = { type: "assistant", message: { content: [{ type: "text", text: "One moment." }] } };

  it.each([
    ["whose coach stops with an error", () => ({ coach: shell("exit 3") }), "the coach ended with exit code 3"],
    ["whose coach never ends its turn", () => ({ coach: turn([saying]) }), "the coach ended without saying that its turn was over"],
    [
      "whose coach can't log in",
      () => ({ coach: turn([{ type: "result", subtype: "success", is_error: true, result: "Not logged in" }]) }),
      "the coach ended its turn with an error (success): Not logged in",
    ],
    ["whose coach isn't there", () => ({ coach: "/nonexistent/coach" }), "the coach couldn't be started (ENOENT)"],
    ["whose runner says something else than JSON", () => ({ runner: shell("echo Hi!") }), "the runner printed something that isn't JSON"],
    ["whose runner is done at once", () => ({ runner: shell(`echo '{"done": true}'`) }), "The runner was done before saying anything"],
  ])("fails one %s, and says so", async (_, options, problem) => {
    const outcome = await run(undefined, options());
    expect(outcome.verdict).toBe("failed");
    expect(outcome.walkthrough).toContain(problem);
  });

  it("shows how far the session got, and still checks the expectations", async () => {
    const outcome = await run(changed({ expectations: [runToday([])] }), { coach: turn([saying]) });
    expect(outcome.walkthrough).toContain("> One moment.");
    expect(outcome.findings[0]!.finding.verdict).toBe("passed");
    expect(outcome.verdict).toBe("failed");
  });

  it("removes its stores all the same", async () => {
    const temporary = temporaryFolder("run");
    await run(undefined, { coach: shell("exit 3"), temporary });
    expect(readdirSync(temporary)).toEqual([]);
  });

  it.each([
    [
      "a call that a tool refuses",
      { "added to the record": [{ add_shoe: { id: "racer-red" } }, { log_run: { date: "2028-01-11", distance: 4, shoe: "lost-pair" } }] },
      "Added to the record, call 2 (log_run)",
    ],
    [
      "a document that's there already",
      { "added to the record": [{ write_document: { path: "Runner Profile.md", content: "Another", create_only: true } }] },
      "Added to the record, call 1 (write_document)",
    ],
    [
      "a Home Timezone that isn't the Runner Profile's",
      { "home timezone": "Asia/Tokyo" },
      "The scenario is on Wednesday 2028-01-12 in Asia/Tokyo, but by the Athlete Record it's Wednesday 2028-01-12 in America/Chicago",
    ],
  ])("doesn't start a session on a starting Athlete Record with %s", async (_, changes, problem) => {
    // 18:30 in Tokyo is 03:30 in Chicago, the same day.
    const outcome = await run(changed(changes));
    expect(outcome).toMatchObject({ verdict: "failed", session: [], findings: [], problem: expect.stringContaining(problem) });
    expect(outcome.walkthrough).toContain(problem);
  });
});
