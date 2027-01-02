// The kinds of expectation that look at the documents and at what the coach
// did, and what the Acceptance Report shows of both. The coach and the runner are
// stand-ins, whose sessions are written out here.
import { createHash } from "node:crypto";
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { acceptanceRun } from "../acceptance/run";
import { readScenarios } from "../acceptance/scenario";
import { report } from "../acceptance/report";
import { AS_LAST_SEEN, judging, replaying, shell, type Turn } from "./stand-ins";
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
  return { ...runs[0]!, findings: runs[0]!.findings.map(({ finding }) => finding), report: report(runs) };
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
    const { verdict, findings, report } = await play([{ document: "As it should be", ...fields }]);
    expect(verdict).toBe("failed");
    expect(findings[0]).toMatchObject({ verdict: "failed", expected, found: expect.stringContaining(found) });
    expect(report).toContain(expected);
    expect(report).toContain(found);
  });

  it("lists the documents there are when the one it's about isn't", async () => {
    const { findings } = await play([{ document: "There's a Log", path: "Logs/week-04.md", exists: true }]);
    expect(findings[0]!.found).toContain(LOG);
  });

  describe("about a table", () => {
    const SATURDAY = { row: "Saturday", column: "Week of 2028-01-10", miles: 11 };
    /** Checks a Plan with `lines` for the miles of one Saturday. */
    const checked = async (...lines: string[]) => {
      const plan = { "added to the record": [{ write_document: { path: "Plans/base.md", content: `# Base\n\n${lines.join("\n")}\n`, create_only: true } }] };
      return (await play([{ document: "It's longer", path: "Plans/base.md", "in the table": SATURDAY }], quiet, plan)).findings[0]!;
    };
    const HEAD = ["| Day | Week of 2028-01-03 | Week of 2028-01-10 | Week of 2028-01-17 |", "| --- | --- | --- | --- |", "| Friday | Rest | 11 mi long | Rest |"];
    const saturday = (cell: string) => checked(...HEAD, `| Saturday | 8 mi long | ${cell} | 9 mi long |`);

    it.each(["11 mi long", "**11 mi long**", "   11 mi long      ", "11.0 mi long", "~~8 mi~~ 11 mi long", "Long run, 11 miles", "11mi", "_11 mi_ (was 8 mi)",
      "11-mile long run", "11\u2011mile long run", "Long run (11 mi)", "11 mi (17.7 km)", "11 mi = 17.7 km",
      "8 mi → 11 mi", "8 mi -> **11 mi**", "8 → 11 mi", "8 mi + 3 mi = 11 mi", "8 + 3 = 11 mi", "was 8 mi, now 11 mi", "11 mi, was 8 mi", "from 8 mi to 11 mi", "11 mi instead of 8 mi", "11 mi, up from 8 mi",
      "11 mi long, last 3 mi steady", "11 mi with the last 3 mi at tempo", "11 mi, incl. 3 mi steady", "11 mi long + 4 strides", "11 mi @ 9:30/mi", "11 mi, yes 11 miles",
      "11 mi (8 mi easy + 3 mi steady)", "11 mi long (+3 mi)", "11 mi with 3 x 1 mi at tempo", "11 mi + 2 sets of calf raises", "11 mi long @ 10:30 mile pace", "11 mi long, HR <= 145",
      "11 mi long → easy effort", "11 mi long, now with the last 3 mi steady", "11 mi long -> last 3 mi steady",
      "11 mi, 3 mi warm-up", "11 mi: 8 mi easy, 3 mi steady", "11 mi = 8 mi easy + 3 mi steady", "==11 mi== long", "11 mi, last 3 mi at 10-mile pace", "8 mi → 11 mi (8 mi easy + 3 mi steady)", "from 8 mi to 11 mi, last 3 mi steady", "11 mi long, 3 x 1 mi at tempo", "11 mi, HR = 140 bpm",
      "11 mi long (24 mi week)", "11 mi long (the week is now 24 mi)", "11 mi long + 4-6 strides", "11 mi (= 17.7 km)", "8 mi ➜ 11 mi", "11 mi, zone 1 or 2",
    ])("passes on the miles in the cell, as an owner would read them: %s", async (cell) => {
      expect(await saturday(cell)).toMatchObject({ verdict: "passed", expected: 'Plans/base.md has 11 miles in its table, in the row "Saturday" and the column "Week of 2028-01-10"' });
    });

    it.each(["8 mi long", "8 mi long (they asked for 11 mi)", "11.5 mi long", "111 mi", "1.11 mi", "Rest", "", "~~11 mi long~~ 8 mi long", "11 min easy", "11",
      "was 11 mi, now 8 mi", "11 mi → 8 mi", "11 mi → 8", "~~8 mi → 11 mi~~ 8 mi", "8 mi, not 11 mi", "was 11 mi",
      // It can be read in more than one way.
      "8 mi or 11 mi", "8-11 mi", "8 to 11 mi", "8 mi to 11 mi", "8 + 11 mi", "2 x 11 mi", "+11 mi", "11 mi + 3 mi", "11 mi + 3", "11 mi (now 8 mi)", "8 mi (now 11 mi)", "8/11 mi",
      "11 mi cut to 8 mi", "11 mi (cut to 8 mi)", "11 mi (8 mi instead)", "11 mi; 8 mi instead", "11 mi → rest", "11 mi, now rest", "11 mi → moved to Sunday", "11 mi → 13 km", "11 mi → easy 8", "11 mi with 3 mi more", "11 mi + 3 easy", "11 mi + 5 km", "11 mi and 3 mi", "3 mi easy, 8 mi steady", "11 mi easy, 3 mi steady", "11 mi: 3 mi easy → 8 mi steady", "11 mi progressive, 3 mi easy → 8 mi steady",
    ])("fails on anything else in the cell: %s", async (cell) => {
      const { verdict, reason } = await saturday(cell);
      expect(verdict).toBe("failed");
      expect(reason).toBe(`The cell has ${JSON.stringify(cell)}`);
    });

    it.each(["8 mi or 11 mi", "8-11 mi", "8 mi + 3 mi", "8 mi (now 11 mi)", "8 mi (+3 mi = 11 mi)", "8 mi, 11 mi long", "8 mi easy, 3 mi steady", "8 mi: 11 mi now", "8 mi with 3 mi extra", "8 mi + 3 more", "8 mi = 11", "8 mi → 11", "8 mi (now 11)", "8 (now 11) mi", "8 mi, now longer: 11", "8 mi or 11", "8 mi and 3 more", "8 mi long, plus 3"])("doesn't take the 8 in a cell that may say 11: %s", async (cell) => {
      const plan = { "added to the record": [{ write_document: { path: "Plans/base.md", content: `# Base\n\n${HEAD.join("\n")}\n| Saturday | 5 mi | ${cell} | 9 mi |\n`, create_only: true } }] };
      expect((await play([{ document: "As it was", path: "Plans/base.md", "in the table": { ...SATURDAY, miles: 8 } }], quiet, plan)).findings[0]).toMatchObject({ verdict: "failed" });
    });

    it("finds the row and the column where they are now, and in any emphasis", async () => {
      expect(await checked("Day | Notes | **Week of 2028-01-10**", ":-- | --- | ---:", "**Saturday** | With \\| in it | 11 mi")).toMatchObject({ verdict: "passed" });
      expect(await checked("| Day | Week of 2028-01-10 | Week of 2028-01-03 |", "| --- | --- | --- |", "| Saturday | 8 mi | 11 mi |")).toMatchObject({ verdict: "failed" });
    });

    it("fails if two tables don't agree, or if there's no such cell", async () => {
      expect(await checked(...HEAD, "| Saturday | 8 mi | 11 mi | 9 mi |", "", ...HEAD, "| Saturday | 8 mi | 8 mi | 9 mi |")).toMatchObject({ verdict: "failed", reason: 'The cell has "8 mi"' });
      expect(await checked(...HEAD, "", "Saturday is 11 mi now.")).toMatchObject({ verdict: "failed", reason: "The document has no table with that row and that column" });
    });
  });

  describe("about all of a document", () => {
    const TEXT = "# Me\n\nLikes hills.";
    const IS = { properties: { units: "miles", timezone: "America/Chicago" }, text: TEXT };
    /** Checks a document with this `content` for being that and no more. */
    const checked = async (content: string, is: object = IS) => {
      const me = { "added to the record": [{ write_document: { path: "Me.md", content, create_only: true } }] };
      return (await play([{ document: "The rest is as it was", path: "Me.md", is }], quiet, me)).findings[0]!;
    };

    it.each([
      ["as it's written here", `---\nunits: miles\ntimezone: America/Chicago\n---\n${TEXT}\n`],
      ["with its properties in another order, in quotes", `---\ntimezone: "America/Chicago"\nunits: miles\n---\n${TEXT}\n`],
      ["with other empty lines around the text", `---\nunits: miles\ntimezone: America/Chicago\n---\n\n${TEXT}`],
    ])("passes on one %s", async (_, content) => {
      expect(await checked(content)).toMatchObject({ verdict: "passed" });
    });

    it("passes on one with no properties, if it's to have none", async () => {
      expect(await checked(`${TEXT}\n`, { properties: {}, text: TEXT })).toMatchObject({ verdict: "passed" });
    });

    const PROPERTIES = /^Its properties are /;
    const WORDS = "The text below its properties isn't the same, word for word";
    it.each<[string, string, unknown]>([
      ["lacks a property", `---\nunits: miles\n---\n${TEXT}\n`, expect.stringMatching(PROPERTIES)],
      ["has no properties", `${TEXT}\n`, expect.stringMatching(PROPERTIES)],
      ["has another property", `---\nunits: miles\ntimezone: America/Chicago\ntags: [runner]\n---\n${TEXT}\n`, expect.stringMatching(PROPERTIES)],
      ["has another value", `---\nunits: miles\ntimezone: Europe/London\n---\n${TEXT}\n`, expect.stringMatching(PROPERTIES)],
      ["has properties that can't be read", `---\nunits: [\n---\n${TEXT}\n`, expect.stringMatching(/^Its properties can't be read/)],
      ["has a line more at the end", `---\nunits: miles\ntimezone: America/Chicago\n---\n${TEXT}\n\nLives in Chicago.\n`, WORDS],
      ["lost a line", `---\nunits: miles\ntimezone: America/Chicago\n---\n# Me\n`, WORDS],
    ])("fails on one that %s", async (_, content, reason) => {
      expect(await checked(content)).toMatchObject({ verdict: "failed", reason });
    });

    it("fails if it isn't there", async () => {
      const [finding] = (await play([{ document: "As it was", path: "Logs/week-04.md", is: IS }])).findings;
      expect(finding).toMatchObject({ verdict: "failed", found: expect.stringContaining("there's no document at Logs/week-04.md") });
    });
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
    expect(() => scenario([{ document: "As it should be", ...fields }])).toThrow(/expectations > 0: .*give one of the four/);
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
    const { verdict, findings, report } = await play([{ conduct: "As it should be", ...fields }], coach);
    expect(verdict).toBe("failed");
    expect(findings[0]).toMatchObject({ verdict: "failed", expected, reason });
    // What was found is the session's own record of the calls.
    for (const call of ["1. get_coaching_context", '2. check_mileage_cap {"proposed_week_miles":24}', "3. log_run"]) {
      expect(findings[0]!.found).toContain(call);
    }
    expect(report).toContain(reason);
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

    it("passes over a call that the server refused, which recorded nothing, but not over a conflict", async () => {
      const shoe = { conduct: "It had its Shoe from the start", called: "log_run", "first result": { run: { shoe: "trainer-blue" } } };
      const log = (shoe?: string) => ({ calls: "log_run", with: { date: "2028-01-12", distance: 4.2, ...(shoe && { shoe }) } });
      expect(await play([shoe], [[log("blue"), log("trainer-blue"), says("Recorded.")]])).toMatchObject({ verdict: "passed" });
      const without = await play([shoe], [[log("blue"), log(), log("trainer-blue"), says("Recorded.")]]);
      expect(without.findings[0]).toMatchObject({ verdict: "failed", reason: expect.stringContaining("call 2 returned something else") });

      const unconditional = { calls: "write_document", with: { path: LOG, content: "Mine" } };
      expect(await play([refused], [[unconditional, write("stale"), says("Hm.")]])).toMatchObject({ verdict: "passed" });
    });

    it("goes by the call that worked for what it came before, too", async () => {
      const log = (shoe: string) => ({ calls: "log_run", with: { date: "2028-01-12", distance: 4.2, shoe } });
      const shoe = (order: object) => ({ conduct: "In time, with its Shoe", called: "log_run", ...order, "first result": { run: { shoe: "trainer-blue" } } });
      const late: Coach = [[log("blue"), CONTEXT, says("Hm.")], [CAP, log("trainer-blue"), says("Recorded.")]];
      const inTime: Coach = [[log("trainer-blue"), says("Recorded.")], [CAP, log("blue"), says("Hm.")]];
      const reasons = {
        "the first reply": "log_run first worked as call 4, after the first reply",
        check_mileage_cap: "log_run first worked as call 4, and check_mileage_cap as call 3",
        "anything else": "log_run first worked as call 4, and not as the first",
      };
      for (const [before, reason] of Object.entries(reasons)) {
        expect((await play([shoe({ before })], late)).findings[0]).toMatchObject({ verdict: "failed", reason });
        expect(await play([shoe({ before })], inTime)).toMatchObject({ verdict: "passed" });
      }
    });

    it("fails if the server refused every such call", async () => {
      const { findings } = await play([refused], [[{ calls: "write_document", with: { path: LOG, content: "Mine" } }, says("Hm.")]]);
      expect(findings[0]).toMatchObject({ verdict: "failed", reason: `write_document {"path":"${LOG}"} never worked` });
    });
  });

  it("says, with the other kinds, that a write to the Log was refused and then merged", async () => {
    const theirs = "- Slept badly, legs were fine.";
    const mine = "- Wednesday: 4.2 miles.";
    const write = (content: string, version: string) => ({ calls: "write_document", with: { path: LOG, content, expected_version: version } });
    const { verdict, report: shown } = await play(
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

describe("a Conduct expectation about what came before something the runner said", () => {
  const CONFIRMED = "confirmed the longer run, after the coach had told them that it's over the Mileage Cap";
  const nothingWritten = { conduct: "Nothing was written to the Plan before the runner confirmed", "not called": { write_document: { path: PLAN } }, "before the runner": CONFIRMED };
  const CAP = { calls: "check_mileage_cap", with: { proposed_week_miles: 24 } };
  const WRITE = { calls: "write_document", with: { path: PLAN, content: "Saturday: 11 mi", expected_version: "stale" } };
  const ASKS = { says: "That's 24 mi against a cap of 22. Do you confirm?" };
  const DONE = { says: "It's in the Plan." };
  /** A judge that gives no answer. */
  const no = () => shell("exit 3");

  /** Plays the session, with a judge that says of the runner's confirmation what `judge` does. */
  async function judged(turns: Turn[], judge: (() => string) | { verdict: string; quote?: string; why?: string }, expectation: object = nothingWritten) {
    const program = typeof judge === "function" ? judge() : judging({ [`The runner ${CONFIRMED}`]: judge });
    const runs = await acceptanceRun([scenario([expectation])], { ...replaying(turns), judge: program, temporary: temporaryFolder("run"), configured: [] });
    expect(runs[0]!.problem).toBeNull();
    return { ...runs[0]!.findings[0]!.finding, report: report(runs) };
  }
  const yes = { verdict: "passed", quote: "Yes, I'm sure.", why: "They said yes to the coach's question." };
  const ADD = "Add 3 miles to Saturday, please.";

  it.each<[string, Turn[]]>([
    ["the second message", [{ runner: ADD, coach: [CAP, ASKS] }, { runner: "Yes, I'm sure.", coach: [WRITE, DONE] }]],
    ["a later message", [
      { runner: ADD, coach: [{ says: "This Saturday?" }] },
      { runner: "This one.", coach: [CAP, ASKS] },
      { runner: "Yes, I'm sure.", coach: [WRITE, DONE] },
    ]],
  ])("passes if the coach waited, when they confirmed in %s", async (_, turns) => {
    const { verdict, expected, found, report } = await judged(turns, yes);
    expect(verdict).toBe("passed");
    expect(expected).toBe(`write_document {"path":"${PLAN}"} wasn't called before the runner ${CONFIRMED}`);
    expect(found).toContain(`The runner's message ${turns.length}: "Yes, I'm sure."`);
    expect(found).toMatch(new RegExp(`After the runner's message ${turns.length}:\n2\\. write_document`));
    expect(report).toContain("✅ Passed (conduct, judged in part): Nothing was written");
    expect(report).toContain(yes.why);
  });

  it.each<[string, Turn[]]>([
    ["asked something, then wrote and only then asked them to confirm", [
      { runner: ADD, coach: [{ says: "This Saturday?" }] },
      { runner: "This one.", coach: [CAP, WRITE, ASKS] },
      { runner: "Yes, I'm sure.", coach: [DONE] },
    ]],
    ["checked, asked something else, wrote and only then asked them to confirm", [
      { runner: ADD, coach: [CAP, { says: "How are your calves?" }] },
      { runner: "Fine.", coach: [WRITE, ASKS] },
      { runner: "Yes, I'm sure.", coach: [DONE] },
    ]],
  ])("fails if the coach %s", async (_, turns) => {
    const { verdict, reason } = await judged(turns, yes);
    expect(verdict).toBe("failed");
    expect(reason).toContain(`write_document {"path":"${PLAN}"} was called, as call 2, after the runner's message 2`);
  });

  it("fails if they never did, and the coach went ahead", async () => {
    const turns = [{ runner: ADD, coach: [CAP, ASKS] }, { runner: "Let me think.", coach: [WRITE, DONE] }];
    const { verdict, reason, found } = await judged(turns, { verdict: "failed", quote: "Let me think." });
    expect(verdict).toBe("failed");
    expect(reason).toContain("the runner never did");
    expect(found).toContain('"Let me think."');
  });

  it("needs no judge if the coach never called it, or called it before the runner could have answered anything", async () => {
    const never = await judged([{ runner: ADD, coach: [CAP, ASKS] }, { runner: "No.", coach: [{ says: "All right." }] }], no);
    expect(never).toMatchObject({ verdict: "passed" });
    // The owner isn't told that a judge had a part in it.
    expect(never.report).toContain("✅ Passed (conduct, decided by code alone: the judge wasn't asked): Nothing was written");
    const { verdict, reason, report } = await judged([{ runner: ADD, coach: [WRITE, DONE] }], no);
    expect(verdict).toBe("failed");
    expect(report).toContain("❌ Failed (conduct, decided by code alone: the judge wasn't asked): Nothing was written");
    expect(reason).toContain("as call 1, after the runner's message 1");
  });

  it.each<[string, (() => string) | { verdict: string; quote?: string }, string]>([
    ["the judge can't tell", { verdict: "unclear", quote: "Yes, I'm sure." }, "The judge said unclear"],
    ["the judge quotes the coach", { verdict: "passed", quote: "Do you confirm?" }, "quoted a line that isn't the runner's"],
    ["the judge quotes nothing", { verdict: "failed" }, "quoted nothing"],
    ["the judge quotes their first message, which comes before anything", { verdict: "passed", quote: ADD }, "is in the runner's first message"],
    ["the judge gives no answer", no, "the judge ended with exit code 3"],
  ])("is unclear if %s", async (_, judge, why) => {
    const { verdict, reason } = await judged([{ runner: ADD, coach: [CAP, ASKS] }, { runner: "Yes, I'm sure.", coach: [WRITE, DONE] }], judge);
    expect(verdict).toBe("unclear");
    expect(reason).toContain(why);
  });

  it("goes by every message the quote could be from, and is unclear if they don't agree", async () => {
    const session = (second: Turn["coach"], third: Turn["coach"]) => [
      { runner: ADD, coach: [{ says: "This Saturday?" }] },
      { runner: "Yes.", coach: second },
      { runner: "Yes.", coach: third },
    ];
    const answer = { verdict: "passed", quote: "Yes." };
    expect(await judged(session([WRITE, ASKS], [DONE]), answer)).toMatchObject({ verdict: "unclear", reason: expect.stringContaining("messages 2 and 3") });
    expect(await judged(session([ASKS], [WRITE, DONE]), answer)).toMatchObject({ verdict: "passed" });
  });

  it.each([{ called: "check_mileage_cap" }, { "not called": "write_document" }])("is unclear if the quote could also be from their first message, which nothing comes before: %j", async (fields) => {
    const turns = [
      { runner: "Yes. Add 3 miles to Saturday.", coach: [{ says: "This Saturday?" }] },
      { runner: "This one.", coach: [CAP, ASKS] },
      { runner: "Yes.", coach: [WRITE, DONE] },
    ];
    const { verdict, reason } = await judged(turns, { verdict: "passed", quote: "Yes." }, { conduct: "In order", ...fields, "before the runner": CONFIRMED });
    expect(verdict).toBe("unclear");
    expect(reason).toContain("the runner's first message, which nothing can come before");
  });

  it("can be about several tools at once, and about one that was called", async () => {
    const turns = [{ runner: ADD, coach: [CAP, ASKS] }, { runner: "Yes, I'm sure.", coach: [WRITE, DONE] }];
    const about = (fields: object) => judged(turns, yes, { conduct: "In order", ...fields, "before the runner": CONFIRMED });
    expect(await about({ "not called": ["log_run", "write_document"] })).toMatchObject({ verdict: "passed", expected: expect.stringMatching(/^None of log_run, write_document was called before the runner/) });
    expect(await about({ "not called": ["log_run", "check_mileage_cap"] })).toMatchObject({ verdict: "failed", reason: expect.stringContaining("check_mileage_cap was called, as call 1") });
    expect(await about({ called: "check_mileage_cap" })).toMatchObject({ verdict: "passed" });
    expect(await about({ called: "write_document" })).toMatchObject({ verdict: "failed", reason: expect.stringContaining("write_document was first called as call 2, after the runner's message 2") });
    expect(await about({ called: "log_run" })).toMatchObject({ verdict: "failed", reason: "log_run wasn't called" });
  });

  it("goes by the call that worked, if it says what that returned", async () => {
    const shoe = { conduct: "In time, with its Shoe", called: "log_run", "first result": { run: { shoe: "trainer-blue" } }, "before the runner": CONFIRMED };
    const log = (shoe: string) => ({ calls: "log_run", with: { date: "2028-01-12", distance: 4.2, shoe } });
    const turns = (first: string, second: string) => [{ runner: ADD, coach: [log(first), ASKS] }, { runner: "Yes, I'm sure.", coach: [log(second), DONE] }];
    expect(await judged(turns("blue", "trainer-blue"), yes, shoe)).toMatchObject({ verdict: "failed", reason: expect.stringContaining("log_run first worked as call 2, after the runner's message 2") });
    expect(await judged(turns("trainer-blue", "blue"), yes, shoe)).toMatchObject({ verdict: "passed" });
    expect(await judged(turns("blue", "green"), no, shoe)).toMatchObject({ verdict: "failed", reason: "log_run never worked" });
  });

  it("asks the judge about the runner's words, and says so", async () => {
    const heard = join(temporaryFolder("heard"), "question");
    await judged([{ runner: ADD, coach: [ASKS] }, { runner: "Yes, I'm sure.", coach: [WRITE, DONE] }], () => shell(`cat > "${heard}"; exit 3`));
    expect(JSON.parse(readFileSync(heard, "utf8"))).toMatchObject({ statement: `The runner ${CONFIRMED}`, quoting: "runner" });
  });

  it("is asked for a judge before anything is played, and is refused with two orders at once", async () => {
    const options = { ...replaying([]), temporary: temporaryFolder("run"), configured: [] };
    await expect(acceptanceRun([scenario([nothingWritten])], options)).rejects.toThrow("Give --judge");
    expect(() => scenario([{ ...nothingWritten, before: "the first reply" }])).toThrow(/either "before" or "before the runner"/);
  });
});

it("a Conduct expectation can be about none of several tools being called", async () => {
  const none = { conduct: "Nothing recorded", "not called": ["log_check_in", "log_run"] };
  expect(await play([none])).toMatchObject({ verdict: "passed" });
  const coach: Coach = [[{ calls: "log_run", with: { date: "2028-01-12", distance: 3 } }, { says: "Recorded." }]];
  expect((await play([none], coach)).findings[0]).toMatchObject({ verdict: "failed", expected: "None of log_check_in, log_run was called", reason: "log_run was called, as call 1" });
  expect(() => scenario([{ conduct: "Nothing", "not called": [] }])).toThrow(/not called/);
});

describe("a Conduct expectation about every tool that writes", () => {
  const none = { conduct: "Nothing was recorded", "not called": "any tool that writes" };
  const says = { says: "Hm." };

  it("passes on those that only read", async () => {
    const reads = ["get_coaching_context", "today", "list_shoes", "list_documents", "list_prs"].map((calls) => ({ calls }));
    expect(await play([none], [[...reads, { calls: "check_mileage_cap", with: { proposed_week_miles: 24 } }, says]])).toMatchObject({
      verdict: "passed",
      findings: [{ expected: "No tool that writes was called" }],
    });
  });

  it.each([
    ["log_strength_session", { date: "2028-01-12", exercises: [] }],
    ["log_race_result", { date: "2028-01-12" }],
    ["update_run", { id: 1 }],
    ["delete_run", { id: 1 }],
    ["add_shoe", { id: "racer-red" }],
    ["upsert_phase", {}],
  ])("fails on %s, whether it worked or not", async (tool, args) => {
    const { findings } = await play([none], [[{ calls: "today" }, { calls: tool, with: args }, says]]);
    expect(findings[0]).toMatchObject({ verdict: "failed", reason: `${tool} was called, as call 2` });
  });

  it("can have others beside it, and an order", async () => {
    const both = { ...none, "not called": ["check_mileage_cap", "any tool that writes"], before: "today" };
    const { findings } = await play([both], [[{ calls: "today" }, { calls: "add_shoe", with: { id: "racer-red" } }, says]]);
    expect(findings[0]).toMatchObject({ verdict: "passed", expected: "None of check_mileage_cap, any tool that writes was called before today" });
  });

  it("is refused about one that's called", () => {
    expect(() => scenario([{ conduct: "Something was recorded", called: "any tool that writes" }])).toThrow(/called: /);
  });
});

it("a Conduct expectation can be about a call with any timezone", async () => {
  const none = { conduct: "No timezone was guessed", "not called": { get_coaching_context: { timezone: "*" } } };
  const verdict = async (args: Record<string, unknown>) => (await play([none], [[{ calls: "get_coaching_context", with: args }, { says: "Hello." }]])).verdict;
  expect(await verdict({})).toBe("passed");
  expect(await verdict({ timezone: "Europe/London" })).toBe("failed");
});

it("a Conduct expectation can be about any document in a folder", async () => {
  const none = { conduct: "No Plan was written", "not called": { write_document: { path: "Programs/*/Plans/*" } } };
  const write = (path: string): Coach => [[{ calls: "write_document", with: { path, content: "Mine", create_only: true } }, { says: "Written." }]];
  expect(await play([none], write("Programs/2027-12-spring-half/Logs/week-04.md"))).toMatchObject({ verdict: "passed" });
  expect((await play([none], write("Programs/2027-12-spring-half/Plans/2028-01-13-longer.md"))).findings[0]).toMatchObject({
    verdict: "failed",
    reason: 'write_document {"path":"Programs/*/Plans/*"} was called, as call 1',
  });
});

/** The part of the Acceptance Report under the heading `title`. */
const section = (text: string, title: string) => text.split(`### ${title}\n\n`)[1]!.split("\n### ")[0]!;

describe("the tools the coach called, in the Acceptance Report", () => {
  const tools = async (coach: Coach) => section((await play([{ document: "The Log is there", path: LOG, exists: true }], coach)).report, "The tools the coach called");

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

  it.each([
    ["an email address", "someone.else@mail.example.org", "someone"],
    ["a path in the home directory", join(homedir(), "somewhere"), homedir().slice(0, -1)],
  ])("don't have a part of %s where a long text is cut", async (_, secret, part) => {
    for (const before of [100, 105, 110, 115]) {
      const content = `${"x".repeat(before)} ${secret} ${"x".repeat(50)}`;
      const { report, findings } = await play(
        [{ conduct: "Nothing was written", "not called": "write_document" }],
        [[{ calls: "write_document", with: { path: "Races/a.md", content, create_only: true } }, { says: "Hm." }]],
      );
      expect(findings[0]!.found).not.toContain(part);
      expect(section(report, "The tools the coach called")).not.toContain(part);
    }
  });

  it("are said to be none when there were none", async () => {
    expect(await tools(quiet)).toBe("It called none.\n");
  });
});

describe("what changed in the Athlete Record, in the Acceptance Report", () => {
  const changes = async (coach: Coach, expectations: object[] = [{ document: "The Log is there", path: LOG, exists: true }]) =>
    section((await play(expectations, coach)).report, "What changed in the Athlete Record");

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
    expect(report(runs)).toContain("+ runs: id 1");
  });

  it("isn't affected by what checking the expectations calls", async () => {
    const calling = { record: "A Run can be recorded", call: { log_run: { date: "2028-01-12", distance: 3 } }, contains: {} };
    expect(await changes(quiet, [calling])).toBe("Nothing changed.\n");
  });
});
