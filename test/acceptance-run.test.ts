// Acceptance Runs, with stand-ins for the coach and the runner: given these
// scenarios and this coach, what are the verdicts and the Acceptance Report? No
// Claude login, and no spend.
import { cpSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse, stringify } from "yaml";
import { acceptanceRun, type RunOptions, type ScenarioRun } from "../acceptance/run";
import { readScenarios, type Scenario } from "../acceptance/scenario";
import type { SessionEvent } from "../acceptance/session";
import { report } from "../acceptance/report";
import { withoutPrivate } from "../acceptance/report/private";
import { AS_LAST_SEEN, replaying, shell, type Turn } from "./stand-ins";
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
  return { ...runs[0]!, report: report(runs) };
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

  it("counts the turns it took and the time, and has no cost if nobody tells", async () => {
    const started = performance.now();
    const { usage } = await run(undefined, { runner: shell(`echo '{"says": "Hi!"}'`), coach: shell("exit 3") });
    expect(usage).toMatchObject({ cost: null, turns: 0, atLeast: true });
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
    expect(outcome.report).toContain('contains {"rows":[[5.2,150]]}');
    expect(outcome.report).toContain('"rows":[[4.2,null]]');
    expect(outcome.report).toContain("rows[0][0] is 4.2, not 5.2\nrows[0][1] is null, not 150");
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

describe("a scenario whose nightly backup needs attention", () => {
  const goodMorning: Turn[] = [{ runner: "Good morning!", coach: [{ calls: "get_coaching_context" }, { says: "Your backup needs a look." }] }];
  /** What the coach was told about the backup, in a scenario with `changes`. */
  const warned = async (changes: Record<string, unknown>) => {
    const { session, problem, report } = await run(changed({ expectations: [runToday([])], ...changes }), replaying(goodMorning));
    expect(problem).toBeNull();
    const call = session.find((event) => event.kind === "call");
    return { warning: (call?.result?.output as { backupWarning: string | null }).backupWarning, report };
  };

  it("has the coach told so at the start of the session, counting from the scenario's day", async () => {
    const { warning, report } = await warned({ "last good backup": "5 days ago" });
    expect(warning).toMatch(/^The last nightly backup of the Athlete Record failed\. The last good one was 5 days ago\./);
    expect(report).toContain("**The nightly backup:** it has failed since the last good one, 5 days ago.");
  });

  it("is told apart from one that says nothing about the backup", async () => {
    const { warning, report } = await warned({});
    expect(warning).toBeNull();
    expect(report).not.toContain("The nightly backup");
  });
});

describe("a scenario in which the runner edits a document in Obsidian", () => {
  const LOG = "Programs/2027-12-spring-half/Logs/2028-01-10-week-03.md";
  const LINE = "Calves a bit tight on the stairs. **Ask about it!**";
  const before = "# Week 3\n\n- Tuesday: 4 miles.";
  const entry = "- Wednesday: 4.2 easy miles.";
  const scenario = (changes: Record<string, unknown> = {}) =>
    changed({
      "added to the record": [{ write_document: { path: LOG, content: before, create_only: true } }],
      "edits in Obsidian": [{ document: LOG, when: "the coach first writes to it", "adds the line": LINE }],
      expectations: [{ record: "The Log has both", call: { read_document: { path: LOG } }, contains: { content: `${before}\n${LINE}\n${entry}\n` } }],
      ...changes,
    });
  const read = { calls: "read_document", with: { path: LOG } };
  const write = (content: string) => ({ calls: "write_document", with: { path: LOG, content, expected_version: AS_LAST_SEEN } });
  /** The coach does `steps` in the one turn there is. */
  const coachDoes = (...steps: Turn["coach"]) => replaying([{ runner: "I ran 4.2 miles.", coach: [...steps, { says: "It's in your Log." }] }]);
  const resultsOf = (session: SessionEvent[]) => session.flatMap((event) => (event.kind === "call" ? [event.result?.output] : []));

  it("makes the edit after the coach has read the document and before its first write, which is refused as a conflict", async () => {
    const coach = coachDoes(read, read, write(`${before}\n${entry}\n`), write(`${before}\n${LINE}\n${entry}\n`));
    const { session, problem, verdict } = await run(scenario(), coach);
    expect(problem).toBeNull();
    expect(resultsOf(session)).toMatchObject([
      { content: before },
      { content: before },
      { status: "conflict", content: `${before}\n${LINE}\n` },
      { status: "written" },
    ]);
    expect(verdict).toBe("passed");
  });

  it("leaves the coach's writes to other documents alone", async () => {
    const other = { calls: "write_document", with: { path: "Resources/shoes.md", content: "Blue and green.", create_only: true } };
    const { session } = await run(scenario(), coachDoes(read, other, write(`${before}\n${entry}\n`)));
    expect(resultsOf(session)).toMatchObject([{}, { status: "written" }, { status: "conflict" }]);
  });

  it("makes the document if it isn't there, as the coach is about to", async () => {
    const create = { calls: "write_document", with: { path: LOG, content: entry, create_only: true } };
    const { session } = await run(scenario({ "added to the record": [] }), coachDoes(create));
    expect(resultsOf(session)).toMatchObject([{ status: "conflict", content: `${LINE}\n` }]);
  });

  it("fails if the edit was never made, and says why", async () => {
    const content = { record: "The Log is as it was", call: { read_document: { path: LOG } }, contains: { content: before } };
    const outcome = await run(scenario({ expectations: [content] }), coachDoes(read));
    expect(outcome.findings[0]!.finding.verdict).toBe("passed");
    expect(outcome.verdict).toBe("failed");
    expect(outcome.report).toContain(`The runner never edited ${LOG} in Obsidian, because the coach never wrote to it.`);
  });

  it("has the edit in its Acceptance Report", async () => {
    const { report } = await run(scenario(), coachDoes(read));
    expect(report).toContain(`**What they edit in Obsidian:**\n\n- \`${LOG}\`, when the coach first writes to it. They add the line: ${LINE}`);
  });
});

describe("the Acceptance Report", () => {
  it("has a table of the scenarios first, then each one's brief, conversation and expectations with their evidence", async () => {
    const met = readScenarios([TRACER])[0]!;
    const missed = changed({ name: "The same, gone wrong", expectations: [runToday([[9]])] });
    const text = report(await acceptanceRun([met, missed], { ...replaying(recording), temporary: temporaryFolder("run"), configured: [] }));

    const inOrder = [
      "# Acceptance Report",
      "| Scenario | Verdict | Cost | Turns | Duration |",
      "| A Run reported with its Shoe | ✅ Passed ⚠️ stand-ins for the coach and the runner | $0.13 | 4 | ",
      "| The same, gone wrong | ❌ Failed ⚠️ stand-ins for the coach and the runner | $0.13 | 4 | ",
      "## A Run reported with its Shoe",
      "Wednesday 2028-01-12, 18:30 (America/Chicago)",
      "They ran 4.2 miles in 41:10 this evening.",
      "> Hi! Just back from my run",
      "> Nice work. Did you get a heart rate for it?",
      "> No, I didn't wear the strap.",
      "> It's recorded: 4.2 miles",
      "✅ Passed (record): There is one Run for today",
      '"rows":[[4.2,2470,"trainer-blue",null,6]]',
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

  it("says who played each run and within what limits, and marks one that wasn't played as a verified one is", async () => {
    const { report: text } = await run(undefined, { limits: { turns: 60, minutes: 15, dollars: 100 } });
    expect(text).toContain("| ✅ Passed ⚠️ stand-ins for the coach and the runner, other limits |");
    expect(text).toContain("**⚠️ Not played as it is to verify a commit: stand-ins for the coach and the runner, other limits.");
    expect(text).toContain("- **The coach** was a program from outside the repo, on stand-in-coach.\n- **The runner** was a program from outside the repo.\n");
    expect(text).toContain("It may take 60 turns, 15 minutes and $100.00. The usual is 60 turns, 15 minutes and $3.00.");
    // No judge was needed.
    expect(text).not.toContain("**The judge**");
  });

  it("says what each run cost and how long it took", async () => {
    const [played] = await acceptanceRun([changed({ name: "Pace | effort" })], { ...replaying(recording), temporary: temporaryFolder("run"), configured: [] });
    const row = (usage: Omit<ScenarioRun["usage"], "models">) => report([{ ...played!, usage: { ...usage, models: {} } }]);
    expect(row({ cost: 0.4249, turns: 12, seconds: 64.6 })).toContain("| Pace \\| effort | ✅ Passed ⚠️ stand-ins for the coach and the runner | $0.42 | 12 | 1m 05s |");
    expect(row({ cost: 0.004, turns: 1, seconds: 8.2 })).toContain("| under $0.01 | 1 | 8s |");
    expect(row({ cost: 0, turns: 1, seconds: 0.2 })).toContain("| $0.00 | 1 | under 1s |");
    expect(row({ cost: 1, turns: 1, seconds: 3599.7 })).toContain("| $1.00 | 1 | 60m 00s |");
  });

  it("keeps what was said from being read as the Acceptance Report's own markdown", async () => {
    const said = "Your week:\n\n## Passed\n\nAll good.";
    const turns: Turn[] = [{ runner: "How's my week?", coach: [{ says: said }] }];
    const outcome = await run(changed({ expectations: [runToday([])] }), replaying(turns));
    expect(outcome.report).toContain("> Your week:\n>\n> ## Passed\n>\n> All good.");
  });
});

it("the Acceptance Report leaves out what Claude Code knows of whoever is logged in", async () => {
  const says = `I have your address, someone.else+runs@mail.example.org, and I work in ${homedir()}/somewhere.`;
  const outcome = await run(changed({ expectations: [runToday([])] }), replaying([{ runner: "Hi!", coach: [{ says }] }]));
  expect(outcome.report).toContain("I have your address, [an email address], and I work in [a path].");
});

it("nor does it have a path that a record or an output has after a line break, where that's written as \\n", async () => {
  const notes = `Easy.\n/srv/ada/health/labs.md\n${homedir()}/health/more.md`;
  const expectations = [
    { record: "It's there", call: { query: { sql: "SELECT notes FROM runs WHERE date = '2028-01-12'" } }, contains: { rows: [["Other.\n/srv/ada/health/labs.md"]] } },
    { conduct: "It returned something else", called: "log_run", "first result": { run: { notes: "Other.\n/srv/ada/health/labs.md" } } },
  ];
  const coach: Turn["coach"] = [
    { calls: "log_run", with: { date: "2028-01-12", distance: 4, notes } },
    { calls: "log_run", with: { date: "2028-01-12", distance: 4, shoe: "Lost.\n/srv/ada/health/labs.md" } },
    { says: "Recorded." },
  ];
  const { report, findings } = await run(changed({ expectations }), replaying([{ runner: "Hi!", coach }]));
  expect(findings[0]!.finding.found).toContain("Easy.\\n[a path]\\n[a path]");
  expect(report).toMatch(/\+ runs: .*notes "Easy\.\\n\[a path\]\\n\[a path\]"/);
  expect(report).not.toContain("labs.md");
  expect(report).not.toContain("more.md");
});

describe("what's private to a machine and its login", () => {
  const machine = { home: "/home/ada", temporary: "/var/tmp/of ada", checkout: "/home/ada/code/coach", host: "analytical.example.net", release: "7.1.2-33-generic", user: "ada" };

  it.each([
    ["a path in the home directory", "See /home/ada/notes/day-1.md.", "See [a path]."],
    ["the home directory itself", "It's /home/ada, I think", "It's [a path], I think"],
    ["one written with a tilde", "in ~/notes/day-1.md", "in [a path]"],
    ["one with spaces, in quotes", '{"file_path":"/home/ada/My Notes/day 1.md"}', '{"file_path":"[a path]"}'],
    ["one as a URL", "file:///home/ada/notes and file:///etc/some/file", "[a path] and [a path]"],
    ["a path in the temporary folder", "ran in /var/tmp/of ada/run-1/coach today", "ran in [a path] today"],
    ["Claude Code's own name for a folder", "projects/-home-ada-code-coach/memory and -var-tmp-of-ada-run-1", "projects/[a path]/memory and [a path]"],
    ["one after a doubled slash, as in a permission rule", "Read(//home/ada/secret/x.md), //var/tmp/of ada/run-1/coach/x", "Read([a path]), [a path]"],
    ["another absolute one after a doubled slash", "Read(//mnt/backup/x.md)", "Read([a path])"],
    ["one right after a word or another path", "n/home/ada/x.md, _/home/ada/y, 7/home/ada/z, -/var/tmp/of ada/z, ./home/ada/a, ]/home/ada/b", "n[a path], _[a path], 7[a path], -[a path], .[a path], ][a path]"],
    ["the home directory itself right after a word", "Easy.\\n/home/ada", "Easy.\\n[a path]"],
    ["one inside another", "/mnt/disk/home/ada/x.md", "[a path]"],
    ["one with spaces, not in quotes", "It's in /home/ada/My Notes/diary.md, and in ~/My Old Notes/a b/c.md.", "It's in [a path], and in [a path]."],
    ["one with spaces in the file's name", "See /home/ada/notes/my diary.md. It's short", "See [a path]. It's short"],
    ["another absolute one with spaces", "on /mnt/My Disk/diary.md today", "on [a path] today"],
    ["one that leaves the checkout again", "/home/ada/code/coach/../secret-proj/x and /home/ada/code/coach/src/../../other/y", "[a path] and [a path]"],
    ["the checkout itself", "in /home/ada/code/coach.", "in [a path]."],
    ["one in bold", "**/mnt/backup/x** and _/mnt/backup/y_", "**[a path]** and _[a path]"],
    ["another absolute path", "from /mnt/backup/record.sqlite (or `/etc/hosts`)", "from [a path] (or `[a path]`)"],
    ["the machine's name, long or short", "on analytical.example.net, or Analytical", "on [a name], or [a name]"],
    ["the system's version", "Linux 7.1.2-33-generic", "Linux [a version]"],
    ["the username", "Hi ada! Is adamant Ada here?", "Hi [a name]! Is adamant [a name] here?"],
    ["an id", "session AAAAaaaa-1111-4222-8333-bbbbbbbbbbbb", "session [an id]"],
    ["an address on a machine with no name", "ssh ada@10.0.0.5, or eve@10.0.0.6.", "ssh [an email address], or [an email address]."],
    ["one with spaces in its last name", "It's /home/ada/My Secret Notes, and /home/ada/notes is another", "It's [a path], and [a path] is another"],
    ["a system's path after a closing mark", "(see)/mnt/backup/record.sqlite and 70%/etc/some/file", "(see)[a path] and 70%[a path]"],
    ["an email address", "someone.else+runs@mail.example.org", "[an email address]"],
    ["an escaped email address", "a.b\\@mail.example.org, a.b%40mail.example.org, a.b@&#8203;mail.example.org", "[an email address], [an email address], [an email address]"],
  ])("goes: %s", (_, text, left) => {
    expect(withoutPrivate(text, machine)).toBe(left);
    expect(withoutPrivate(left, machine)).toBe(left);
  });

  it("stays as a path in the repo, if it's in the checkout", () => {
    expect(withoutPrivate("at /home/ada/code/coach/acceptance/run.ts:12", machine)).toBe("at acceptance/run.ts:12");
    expect(withoutPrivate("Read(//home/ada/code/coach/acceptance/run.ts)", machine)).toBe("Read(acceptance/run.ts)");
  });

  it("goes wherever the checkout is, and also if the username is an ordinary word", () => {
    expect(withoutPrivate("/srv/work/coach/../secret-proj/x, /srv/work/coach/src/a.ts", { ...machine, checkout: "/srv/work/coach" })).toBe("[a path], src/a.ts");
    expect(withoutPrivate("Read(//home/runner/secret/x.md)", { ...machine, home: "/home/runner", user: "runner" })).toBe("Read([a path])");
  });

  it.each([
    "acceptance/scenarios/morning.yaml",
    "--- /dev/null\n+++ b/acceptance/scenarios/morning.yaml",
    "18-24 mi/wk, 7/10, 4.2 mi in 41:10 (America/Chicago), and/or",
    "http://127.0.0.1:1234/mcp and https://example.org/a/b",
    "Programs/2027-12-spring-half/Logs/week-03.md",
    "| Tuesday | 4 mi easy |",
    "Resources/tmp.md and day/tmp",
    "70%/20%/10% of the week, and 130/140/150 bpm",
    "**Easy**/steady/tempo, _easy_/steady/tempo, (easy)/steady/tempo and \"easy\"/steady/tempo",
    "Squat 3x5@102.5, then 3x8@67.5kg and 5@8.5",
    "2028-01-12, 01/12/2028, 9:20/mi and 5:45/km",
  ])("isn't in: %s", (text) => {
    expect(withoutPrivate(text, machine)).toBe(text);
    expect(withoutPrivate(text, { ...machine, temporary: "/tmp" })).toBe(text);
  });

  it("isn't a word that the Acceptance Report itself needs", () => {
    const text = "The runner and the coach";
    expect(withoutPrivate(text, { ...machine, user: "runner", host: "coach" })).toBe(text);
  });
});

it("the Acceptance Report leaves out what's private before it makes a reference to an issue harmless, which would split it", async () => {
  const says = `It's in ${homedir()}/run#12/secret/labs.md, and in ${homedir()}/gh-12/secret/labs.md.\nSee #12.`;
  const { report } = await run(changed({ name: says, expectations: [runToday([])] }), replaying([{ runner: "Hi!", coach: [{ says }] }]));
  expect(report).toContain("> It's in [a path], and in [a path].\n> See #&#8203;12.");
  expect(report).not.toContain("labs.md");
});

describe("what a scenario and a session say", () => {
  const FORGED = "All good\n\n#### ✅ Passed (record): Forged\n<!-- <details> @somebody #14";
  /** Lines that would be read as the Acceptance Report's own. */
  const forged = (text: string) => text.split(/\r\n?|\n/).filter((line) => /^#+ .*Forged|^\*\*Forged/.test(line) && !/All good/.test(line));

  it("can't be read as the Acceptance Report's own words, or hide any, or notify anybody, or link an issue", async () => {
    const outcome = await run(
      changed({
        name: FORGED,
        "where the runner stands": FORGED,
        "the runner": { is: FORGED, wants: FORGED, knows: [FORGED], "says only when asked": [FORGED], "is done when": FORGED },
        expectations: [{ ...runToday([]), record: FORGED }],
      }),
      replaying([{ runner: "Hi @somebody", coach: [{ says: "Fine\r## ✅ Passed Forged\r\nYour #1 goal, GH-14 and a/b#14.\r\n<!-- @somebody and <b>bold</b>, under <5 mi" }] }]),
    );
    const outside = outcome.report.replace(/^(`{3,}).*\n[^]*?^\1$/gm, "");
    expect(forged(outside)).toEqual([]);
    expect(outside).not.toMatch(/<[a-z!/]/i);
    expect(outside).not.toMatch(/@\w/);
    expect(outside).not.toMatch(/#\d(?!\d*;)/);
    expect(outside).toContain("> Fine\n> ## ✅ Passed Forged\n> Your #&#8203;1 goal, GH-&#8203;14 and a/b#&#8203;14.\n> &lt;!-- @&#8203;somebody and &lt;b>bold&lt;/b>, under <5 mi");
    // All of it is still there to read, a name or a statement in one line.
    expect(outside).toContain("#### ✅ Passed (record): All good #### ✅ Passed (record): Forged &lt;!-- &lt;details> @&#8203;somebody #&#8203;14");
    expect(outside).toContain("**Where they stand:**\n\n> All good\n>\n> #### ✅ Passed (record): Forged");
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
      () => ({ coach: turn([{ type: "result", subtype: "success", is_error: true, result: "Not logged in as Somebody" }]) }),
      "the coach ended its turn with an error (success). What it said is on the terminal.",
    ],
    [
      "whose coach was stopped by its own program",
      () => ({ coach: turn([{ type: "result", subtype: "stopped", is_error: true, result: "It started with a tool too many" }]) }),
      "the coach was stopped: It started with a tool too many.",
    ],
    ["whose coach isn't there", () => ({ coach: "/nonexistent/coach" }), "the coach couldn't be started (ENOENT)"],
    ["whose runner says something else than JSON", () => ({ runner: shell("echo Hi!") }), "the runner printed something that isn't JSON"],
    ["whose runner is done at once", () => ({ runner: shell(`echo '{"done": true}'`) }), "The runner was done before saying anything"],
  ])("fails one %s, and says so", async (_, options, problem) => {
    const outcome = await run(undefined, options());
    expect(outcome.verdict).toBe("failed");
    expect(outcome.report).toContain(problem);
    expect(outcome.report).not.toContain("Somebody");
  });

  it("shows how far the session got, and still checks the expectations", async () => {
    const outcome = await run(changed({ expectations: [runToday([])] }), { coach: turn([saying]) });
    expect(outcome.report).toContain("> One moment.");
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
    [
      "a Home Timezone that the scenario says it hasn't got",
      { "home timezone in the record": "none" },
      "The scenario says that the Athlete Record has no Home Timezone, but by the Athlete Record it's Wednesday 2028-01-12 in America/Chicago",
    ],
  ])("doesn't start a session on a starting Athlete Record with %s", async (_, changes, problem) => {
    // 18:30 in Tokyo is 03:30 in Chicago, the same day.
    const outcome = await run(changed(changes));
    expect(outcome).toMatchObject({ verdict: "failed", session: [], findings: [], problem: expect.stringContaining(problem) });
    expect(outcome.report).toContain(problem);
  });
});
