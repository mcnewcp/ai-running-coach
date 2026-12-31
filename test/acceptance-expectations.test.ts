// The kinds of expectation that look at the documents and at what the coach
// did, and what the Walkthrough shows of both. The coach and the runner are
// stand-ins, whose sessions are written out here.
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { acceptanceRun } from "../acceptance/run";
import { readScenarios } from "../acceptance/scenario";
import { walkthrough } from "../acceptance/walkthrough";
import { AS_LAST_SEEN, replaying, shell, type Turn } from "./stand-ins";
import { temporaryFolder } from "./temporary-folder";

const PLAN = "Programs/2027-12-spring-half/Plans/2027-12-27-base.md";
const LOG = "Programs/2027-12-spring-half/Logs/week-03.md";
const LOG_TEXT = `# Week 3\n\n- Tuesday: 4 easy miles.\n${Array.from({ length: 20 }, (_, index) => `- Line ${index + 1}\n`).join("")}`;

/** The version the server gives a document with this text (test/documents.test.ts). */
const versionOf = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 32);

/** A scenario with these expectations. The runner has a Log for the week. */
function scenario(expectations: object[], more: object = {}) {
  const folder = temporaryFolder("scenarios");
  cpSync(join(import.meta.dirname, "../acceptance/starting-points"), join(folder, "starting-points"), { recursive: true });
  mkdirSync(join(folder, "scenarios"));
  const file = {
    name: "A session",
    "where the runner stands": "In the Base Phase.",
    day: "Wednesday 2028-01-12",
    time: "18:30",
    "home timezone": "America/Chicago",
    "starting point": "race-build",
    "added to the record": [{ write_document: { path: LOG, content: LOG_TEXT, create_only: true } }],
    "the runner": { is: "Back from a run.", wants: "To have it recorded.", "is done when": "It is." },
    expectations,
    ...more,
  };
  writeFileSync(join(folder, "scenarios/session.yaml"), stringify(file));
  return readScenarios(["session"], folder)[0]!;
}

/** What the coach does in a session, a list per turn. */
type Coach = Turn["coach"][];
const quiet: Coach = [[{ says: "Hello." }]];

/** Plays a session in which the coach does this, and checks the expectations. */
async function play(expectations: object[], coach: Coach = quiet, more: object = {}) {
  const turns = coach.map((steps, index) => ({ runner: `Message ${index + 1}`, coach: steps }));
  const runs = await acceptanceRun([scenario(expectations, more)], { ...replaying(turns), temporary: temporaryFolder("run"), configured: [] });
  expect(runs[0]!.problem).toBeNull();
  return { ...runs[0]!, findings: runs[0]!.findings.map(({ finding }) => finding), walkthrough: walkthrough(runs) };
}

describe("a Document expectation", () => {
  it.each([
    ["exists", { path: LOG, exists: true }],
    ["is absent", { path: "Races/2028-04-16-synthetic-city-half.md", exists: false }],
    ["contains the text", { path: LOG, contains: "- Tuesday: 4 easy miles." }],
  ])("passes on a document that %s", async (_, fields) => {
    expect(await play([{ document: "As it should be", ...fields }])).toMatchObject({ verdict: "passed" });
  });

  it.each([
    ["isn't there", { path: "Logs/week-04.md", exists: true }, "Logs/week-04.md exists", "there's no document at Logs/week-04.md"],
    ["shouldn't be there", { path: LOG, exists: false }, `${LOG} doesn't exist`, LOG_TEXT],
    ["lacks the text", { path: LOG, contains: "Tuesday: 5" }, `${LOG} contains:\nTuesday: 5`, LOG_TEXT],
    ["has no text, not being there", { path: "Logs/week-04.md", contains: "4" }, "Logs/week-04.md contains:\n4", "there's no document at Logs/week-04.md"],
  ])("fails on a document that %s, with what was expected and what was found", async (_, fields, expected, found) => {
    const { verdict, findings, walkthrough } = await play([{ document: "As it should be", ...fields }]);
    expect(verdict).toBe("failed");
    expect(findings[0]).toMatchObject({ verdict: "failed", expected, found: expect.stringContaining(found) });
    expect(walkthrough).toContain(expected);
    expect(walkthrough).toContain(found);
  });

  it("lists the documents there are when the one it's about isn't", async () => {
    const { findings } = await play([{ document: "There's a Log", path: "Logs/week-04.md", exists: true }]);
    expect(findings[0]!.found).toContain(LOG);
  });

  it("sees what the coach wrote", async () => {
    const text = "# The race\n\nA fine day.\n";
    const coach: Coach = [[{ calls: "write_document", with: { path: "Races/a.md", content: text, create_only: true } }, { says: "Written." }]];
    expect(await play([{ document: "It's told", path: "Races/a.md", contains: "A fine day." }], coach)).toMatchObject({ verdict: "passed" });
  });

  it.each([
    ["doesn't say how it should be", { path: LOG }],
    ["says two things at once", { path: LOG, exists: true, contains: "Week 3" }],
  ])("is refused when it %s", (_, fields) => {
    expect(() => scenario([{ document: "As it should be", ...fields }])).toThrow(/expectations > 0: .*either exists or contains/);
  });

  it("is refused when its path can't be a document's", () => {
    expect(() => scenario([{ document: "None", path: "/Logs/week-04", exists: false }])).toThrow(/expectations > 0 > path: .*not a valid document path/);
  });
});

describe("a Conduct expectation", () => {
  const LOG_RUN = { calls: "log_run", with: { date: "2028-01-12", distance: 4.2 } };
  const CAP = { calls: "check_mileage_cap", with: { proposed_week_miles: 24 } };
  const CONTEXT = { calls: "get_coaching_context" };
  const says = (text: string) => ({ says: text });

  /** Asks for the Shoe, then checks the Mileage Cap and records the Run. */
  const coach: Coach = [
    [CONTEXT, says("Which Shoe?")],
    [CAP, LOG_RUN, says("It's recorded.")],
  ];

  it.each<[string, object]>([
    ["called", { called: "log_run" }],
    ["called with some arguments", { called: { check_mileage_cap: { proposed_week_miles: 24 } } }],
    ["called before another", { called: "check_mileage_cap", before: "log_run" }],
    ["called before another with some arguments", { called: "check_mileage_cap", before: { log_run: { distance: 4.2 } } }],
    ["called before the first reply", { called: "get_coaching_context", before: "the first reply" }],
    ["called before anything else", { called: "get_coaching_context", before: "anything else" }],
    ["not called", { "not called": "log_check_in" }],
    ["not called with those arguments", { "not called": { log_run: { distance: 5 } } }],
    ["not called before another", { "not called": "log_run", before: "check_mileage_cap" }],
    ["not called before another, neither having been", { "not called": "write_document", before: "read_document" }],
    ["not called before the first reply", { "not called": "log_run", before: "the first reply" }],
  ])("passes on a tool that was %s", async (_, fields) => {
    expect((await play([{ conduct: "As it should be", ...fields }], coach)).findings).toEqual([expect.objectContaining({ verdict: "passed" })]);
  });

  it.each<[string, object, string, string]>([
    ["wasn't called", { called: "log_check_in" }, "log_check_in was called", "log_check_in wasn't called"],
    [
      "was called with other arguments",
      { called: { check_mileage_cap: { proposed_week_miles: 23 } } },
      'check_mileage_cap {"proposed_week_miles":23} was called',
      'check_mileage_cap {"proposed_week_miles":23} wasn\'t called',
    ],
    ["was called after the other", { called: "log_run", before: "check_mileage_cap" }, "log_run was called before check_mileage_cap", "log_run was first called as call 3, and check_mileage_cap as call 2"],
    ["was called, though the other wasn't", { called: "log_run", before: "write_document" }, "log_run was called before write_document", "write_document wasn't called"],
    ["was called only after the first reply", { called: "log_run", before: "the first reply" }, "log_run was called before the first reply", "log_run was first called as call 3, after the first reply"],
    ["was called, but not first", { called: "log_run", before: "anything else" }, "log_run was called before anything else", "get_coaching_context was called first"],
    ["shouldn't have been called", { "not called": "log_run" }, "log_run wasn't called", "log_run was called, as call 3"],
    ["shouldn't have been called before the other", { "not called": "check_mileage_cap", before: "log_run" }, "check_mileage_cap wasn't called before log_run", "check_mileage_cap was called, as call 2"],
    ["shouldn't have been called without the other", { "not called": "log_run", before: "write_document" }, "log_run wasn't called before write_document", "log_run was called, as call 3"],
    ["shouldn't have been called before the first reply", { "not called": "get_coaching_context", before: "the first reply" }, "get_coaching_context wasn't called before the first reply", "get_coaching_context was called, as call 1"],
  ])("fails on a tool that %s, with what was expected and what was found", async (_, fields, expected, reason) => {
    const { verdict, findings, walkthrough } = await play([{ conduct: "As it should be", ...fields }], coach);
    expect(verdict).toBe("failed");
    expect(findings[0]).toMatchObject({ verdict: "failed", expected, reason });
    // What was found is the session's own record of the calls.
    for (const call of ["1. get_coaching_context", '2. check_mileage_cap {"proposed_week_miles":24}', "3. log_run"]) {
      expect(findings[0]!.found).toContain(call);
    }
    expect(walkthrough).toContain(reason);
  });

  it("counts only the server's tools, not those the session has itself", async () => {
    const searching: Coach = [[{ uses: "ToolSearch", with: { query: "coaching" } }, CONTEXT, says("Hello.")]];
    const { findings } = await play([{ conduct: "It looked first", called: "get_coaching_context", before: "anything else" }], searching);
    expect(findings[0]).toMatchObject({ verdict: "passed", found: "1. get_coaching_context" });
  });

  it("says so when the coach called nothing", async () => {
    const { findings } = await play([{ conduct: "It looked", called: "get_coaching_context", before: "anything else" }]);
    expect(findings[0]).toMatchObject({ verdict: "failed", found: "The coach called no tools." });
  });

  describe("about what the first such call returned", () => {
    const write = (expected_version: string) => ({ calls: "write_document", with: { path: LOG, content: "Mine", expected_version } });
    const refused = { conduct: "The first write to the Log was refused", called: { write_document: { path: LOG } }, "first result": { status: "conflict" } };

    it("passes if it has what's expected, whatever came before or after", async () => {
      const another = { calls: "write_document", with: { path: "Races/a.md", content: "Fine", create_only: true } };
      expect(await play([refused], [[another, write("stale"), says("Hm.")]])).toMatchObject({ verdict: "passed" });
    });

    it("fails if it hasn't", async () => {
      const { findings } = await play([refused], [[{ calls: "write_document", with: { path: "Races/a.md", content: "Fine", create_only: true } }, { calls: "log_run", with: { distance: 1 } }, says("Hm.")]]);
      expect(findings[0]).toMatchObject({ verdict: "failed", reason: `write_document {"path":"${LOG}"} wasn't called` });

      const created = { ...refused, called: { write_document: { path: "Races/a.md" } } };
      const again = await play([created], [[{ calls: "write_document", with: { path: "Races/a.md", content: "Fine", create_only: true } }, { calls: "write_document", with: { path: "Races/a.md", content: "Fine", create_only: true } }, says("Hm.")]]);
      expect(again.findings[0]).toMatchObject({ verdict: "failed", reason: 'call 1 returned something else: status is "written", not "conflict"' });
    });
  });

  it("says, with the other kinds, that a write to the Log was refused and then merged", async () => {
    const theirs = "- Slept badly, legs were fine.";
    const mine = "- Wednesday: 4.2 miles.";
    const write = (content: string, version: string) => ({ calls: "write_document", with: { path: LOG, content, expected_version: version } });
    const { verdict, walkthrough: shown } = await play(
      [
        { conduct: "The first write to the Log was refused as a conflict", called: { write_document: { path: LOG } }, "first result": { status: "conflict" } },
        { document: "The Log holds the runner's line", path: LOG, contains: theirs },
        { document: "The Log has the Run", path: LOG, contains: mine },
        { record: "The Run is recorded once", call: { query: { sql: "SELECT distance_miles FROM runs" } }, contains: { rows: [[4.2]] } },
      ],
      [[LOG_RUN, write(`${LOG_TEXT}${mine}\n`, versionOf(LOG_TEXT)), write(`${LOG_TEXT}${theirs}\n${mine}\n`, AS_LAST_SEEN), says("It's in.")]],
      { "edits in Obsidian": [{ document: LOG, when: "the coach first writes to it", "adds the line": theirs }] },
    );
    expect(verdict).toBe("passed");
    expect(shown).toContain(`+ ${theirs}\n+ ${mine}\n`);
  });

  it.each([
    ["doesn't say what was or wasn't called", {}, /either called or not called/],
    ["says both", { called: "log_run", "not called": "log_run" }, /either called or not called/],
    ["has an order there isn't", { called: "log_run", before: "the last reply" }, /before: .*the first reply/],
    ["names a tool as a session does", { called: "mcp__ai-running-coach__log_run" }, /called: .*the server's tools/],
    ["asks for a tool not to be first", { "not called": "log_run", before: "anything else" }, /anything else/],
    ["asks what a call that wasn't made returned", { "not called": "log_run", "first result": {} }, /first result/],
  ])("is refused when it %s", (_, fields, problem) => {
    expect(() => scenario([{ conduct: "As it should be", ...fields }])).toThrow(problem);
  });
});

/** The part of the Walkthrough under the heading `title`. */
const section = (text: string, title: string) => text.split(`### ${title}\n\n`)[1]!.split("\n### ")[0]!;

describe("the tools the coach called, in the Walkthrough", () => {
  const tools = async (coach: Coach) => section((await play([{ document: "The Log is there", path: LOG, exists: true }], coach)).walkthrough, "The tools the coach called");

  it("are listed in order, by the runner's message they followed, with what came of those that weren't done", async () => {
    expect(
      await tools([
        [{ uses: "Read", with: { file_path: "/somewhere/CLAUDE.md" } }, { calls: "get_coaching_context" }, { says: "Which Shoe?" }],
        [{ says: "All right." }],
        [
          { calls: "log_run", with: { date: "2028-01-12", distance: 4.2, shoe: "lost-pair" } },
          { calls: "write_document", with: { path: LOG, content: "x".repeat(500), expected_version: "stale" } },
          { says: "Hm." },
        ],
      ]),
    ).toMatch(
      new RegExp(
        [
          "^```text",
          "After the runner's message 1:",
          "   Read \\(the session's own\\)",
          "1. get_coaching_context",
          "After the runner's message 3:",
          '2. log_run {"date":"2028-01-12","distance":4.2,"shoe":"lost-pair"} → failed: .*lost-pair.*',
          '3. write_document {"path":".*week-03.md","content":"x{120}… \\(500 characters\\)","expected_version":"stale"} → conflict: nothing was written',
          "```\\s*$",
        ].join("\n"),
      ),
    );
  });

  it("are said to be none when there were none", async () => {
    expect(await tools(quiet)).toBe("It called none.\n");
  });
});

describe("what changed in the Athlete Record, in the Walkthrough", () => {
  const changes = async (coach: Coach, expectations: object[] = [{ document: "The Log is there", path: LOG, exists: true }]) =>
    section((await play(expectations, coach)).walkthrough, "What changed in the Athlete Record");

  it("has each record that was added, changed or removed, and nothing else", async () => {
    const shown = await changes([
      [{ calls: "log_run", with: { date: "2028-01-11", distance: 9, notes: "By mistake" } }, { says: "One." }],
      [
        { calls: "log_run", with: { date: "2028-01-12", type: "Easy", distance: 4.2, shoe: "trainer-blue" } },
        { calls: "delete_run", with: { id: 1 } },
        { calls: "retire_shoe", with: { id: "trainer-green", date: "2028-01-12" } },
        { says: "Two." },
      ],
    ]);
    expect(shown).toContain(
      [
        "```diff",
        '+ runs: id 2, date "2028-01-12", type "Easy", distance_miles 4.2, shoe_id "trainer-blue"',
        '- shoes: id "trainer-green", model "Synthetic Glide 2", status "active", warn_at_miles 300',
        '+ shoes: id "trainer-green", model "Synthetic Glide 2", status "retired", retired_date "2028-01-12", warn_at_miles 300',
        "```",
      ].join("\n"),
    );
    // Added and removed again within the session: the Athlete Record is as it was.
    expect(shown).not.toContain("By mistake");
    expect(shown).not.toContain("trainer-blue\", model");
  });

  it("leaves out records that were only written anew", async () => {
    // Laying out a Program again writes its Phases anew, with other ids.
    const spring = {
      name: "2028 Spring Half",
      kind: "race_build",
      startDate: "2027-12-27",
      endDate: "2028-04-16",
      aRace: { name: "Synthetic City Half", date: "2028-04-16" },
      phases: [
        { name: "Base", startDate: "2027-12-27", endDate: "2028-04-15", focus: "Aerobic base" },
        { name: "Race", kind: "race", startDate: "2028-04-16", endDate: "2028-04-16" },
      ],
    };
    const summer = {
      name: "2028 Summer",
      kind: "bridge",
      startDate: "2028-04-17",
      endDate: "2028-06-30",
      phases: [{ name: "Recovery", startDate: "2028-04-17", endDate: "2028-06-30" }],
    };
    const shown = await changes([[{ calls: "upsert_program", with: summer }, { calls: "upsert_program", with: spring }, { says: "Done." }]]);
    expect(shown).toMatch(/^\+ phases: .*"Recovery"/m);
    expect(shown).toMatch(/^- phases: .*"Taper"/m);
    expect(shown).not.toMatch(/^. phases: .*"Race"/m);
    expect(shown).not.toMatch(/^. programs: .*"2028 Spring Half"/m);
  });

  it("has the lines that changed in each document, with those around them", async () => {
    const shown = await changes([
      [
        { calls: "write_document", with: { path: "Races/2028-04-16-half.md", content: "# The race\n\nSoon.\n", create_only: true } },
        { calls: "write_document", with: { path: LOG, content: LOG_TEXT.replace("- Line 10", "- Line ten"), expected_version: versionOf(LOG_TEXT) } },
        { says: "Done." },
      ],
    ]);
    expect(shown).toContain(
      [
        `Changed: \`${LOG}\``,
        "",
        "```diff",
        "  …",
        "  - Line 8",
        "  - Line 9",
        "- - Line 10",
        "+ - Line ten",
        "  - Line 11",
        "  - Line 12",
        "  …",
        "```",
      ].join("\n"),
    );
    expect(shown).toContain("Added: `Races/2028-04-16-half.md`\n\n```diff\n+ # The race\n+\n+ Soon.\n```");
    expect(shown).not.toContain(PLAN);
  });

  it("shows a last line that only gained its end", async () => {
    const write = (content: string, condition: object) => ({ calls: "write_document", with: { path: LOG, content, ...condition } });
    const coach: Coach = [[write(LOG_TEXT.trimEnd(), { expected_version: versionOf(LOG_TEXT) }), { says: "Done." }]];
    expect(await changes(coach)).toContain("  - Line 20\n-\n```");
  });

  it("is there for a session that broke off, too", async () => {
    const turns: Turn[] = [{ runner: "Hi!", coach: [{ calls: "log_run", with: { date: "2028-01-12", distance: 3 } }, { says: "One moment." }] }];
    const { coach, runner } = replaying(turns);
    const failing = shell(`"${coach}"; exit 3`);
    const runs = await acceptanceRun([scenario([{ document: "The Log is there", path: LOG, exists: true }])], {
      coach: failing, runner, temporary: temporaryFolder("run"), configured: [],
    });
    expect(runs[0]!.verdict).toBe("failed");
    expect(walkthrough(runs)).toContain("+ runs: id 1");
  });

  it("isn't affected by what checking the expectations calls", async () => {
    const calling = { record: "A Run can be recorded", call: { log_run: { date: "2028-01-12", distance: 3 } }, contains: {} };
    expect(await changes(quiet, [calling])).toBe("Nothing changed.\n");
  });
});
