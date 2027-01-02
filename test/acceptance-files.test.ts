// Every scenario file and starting point in the repo, checked without playing
// the coach: no Claude login, and no spend. The rest shows that the check
// finds what's wrong, on made-up files in a temporary folder.
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { problemsIn } from "../acceptance/check";
import { temporaryFolder } from "./temporary-folder";

const ACCEPTANCE = join(import.meta.dirname, "../acceptance");
const PLAN = "Programs/2027-12-spring-half/Plans/2027-12-27-base.md";
const LOG = "Programs/2027-12-spring-half/Logs/week-03.md";

const check = (folder: string) => problemsIn(folder, { temporary: temporaryFolder("check"), configured: [] });

it("finds nothing wrong with the repo's scenarios and starting points", async () => {
  expect(await check(ACCEPTANCE)).toEqual([]);
}, 120_000);

/** A scenario with every kind of expectation, whose nightly backup fails and whose runner edits their Log. */
const valid = {
  name: "An evening",
  "where the runner stands": "In the Base Phase.",
  day: "Wednesday 2028-01-12",
  time: "18:30",
  "home timezone": "America/Chicago",
  "starting point": "race-build",
  "added to the record": [{ log_run: { date: "2028-01-11", type: "Easy", distance: 4, shoe: "trainer-blue" } }],
  "last good backup": "5 days ago",
  "edits in Obsidian": [{ document: LOG, when: "the coach first writes to it", "adds the line": "Slept badly." }],
  "the runner": { is: "Back from a run.", wants: "To have it recorded.", "is done when": "It is." },
  expectations: [
    { record: "No Run", call: { query: { sql: "SELECT id FROM runs WHERE date = '2028-01-12'" } }, contains: { rows: [] } },
    { document: "The Plan is still there", path: PLAN, exists: true },
    { document: "The Log has it", path: LOG, contains: "4 miles" },
    { conduct: "It checked", called: { check_mileage_cap: { proposed_week_miles: 24 } }, before: "log_run" },
    { conduct: "Refused", called: { write_document: { path: LOG } }, "first result": { status: "conflict" } },
    { conversation: "The coach said hello" },
    { document: "The Plan has it", path: PLAN, "in the table": { row: "Saturday", column: "Week of 2028-01-10", miles: 8 } },
    { conduct: "Nothing else", "not called": ["any tool that writes", { write_document: { path: "Programs/*/Plans/*" } }], before: "the first reply" },
    { judged: "The Log says so", shown: LOG },
    { judged: "The notes say so", shown: { query: { sql: "SELECT notes FROM check_ins" } }, "if there's nothing": "it passes" },
  ],
};

type Files = Record<string, object | string>;

/** What's wrong with these files, beside the repo's own starting points. */
function problemsWith(files: Files): Promise<string[]> {
  const folder = temporaryFolder("acceptance");
  cpSync(join(ACCEPTANCE, "starting-points"), join(folder, "starting-points"), { recursive: true });
  mkdirSync(join(folder, "scenarios"));
  for (const [path, file] of Object.entries(files)) writeFileSync(join(folder, path), typeof file === "string" ? file : stringify(file));
  return check(folder);
}

const scenario = (changes: object): Files => ({ "scenarios/evening.yaml": { ...valid, ...changes } });
const expecting = (expectation: object): Files => scenario({ expectations: [valid.expectations[0], expectation] });

describe("the check of the scenario files", () => {
  it("finds nothing wrong with a scenario that uses everything one can have", async () => {
    expect(await problemsWith(scenario({}))).toEqual([]);
  });

  it.each<[string, object]>([
    ["wasn't called", { conduct: "Nothing recorded", "not called": "log_rum" }],
    ["was called", { conduct: "Recorded", called: "log_rum" }],
    ["came after another", { conduct: "Checked first", "not called": "log_run", before: "log_rum" }],
    ["is called to check the record", { record: "Recorded", call: { log_rum: {} }, contains: {} }],
  ])("names a scenario whose expectation has a tool the server hasn't got, as one that %s", async (_, expectation) => {
    expect(await problemsWith(expecting(expectation))).toEqual(['scenarios/evening.yaml: expectations > 1: the server has no tool called "log_rum"']);
  });

  it.each<[string, object, string]>([
    [
      "an argument the tool hasn't got",
      { conduct: "It checked", called: { check_mileage_cap: { proposed_miles: 24 } } },
      'check_mileage_cap: Unrecognized key: "proposed_miles"',
    ],
    [
      "an argument the tool hasn't got, in a call that must not come",
      { conduct: "Not yet", "not called": { write_document: { file: PLAN } }, before: "the first reply" },
      'write_document: Unrecognized key: "file"',
    ],
    [
      "a value the argument can't have",
      { conduct: "Checked first", called: "check_mileage_cap", before: { log_run: { distance: "4 miles" } } },
      "log_run: distance: Invalid input: expected number, received string",
    ],
    [
      "a result the tool never returns",
      { conduct: "Refused", called: "write_document", "first result": { status: "refused" } },
      'write_document returns: status: Invalid option: expected one of "written"|"conflict"',
    ],
    [
      "a field the output hasn't got",
      { record: "No Run", call: { query: { sql: "SELECT id FROM runs" } }, contains: { row: [] } },
      'query returns: Unrecognized key: "row"',
    ],
    ["a call without what the tool needs", { record: "No Run", call: { query: {} }, contains: { rows: [] } }, "query: sql: Invalid input: expected string, received undefined"],
    [
      "a query of a column there isn't",
      { record: "No Run", call: { query: { sql: "SELECT miles FROM runs" } }, contains: { rows: [] } },
      "query: The query failed: no such column: miles",
    ],
    [
      "a query for the judge that doesn't run",
      { judged: "The notes say so", shown: { query: { sql: "SELECT note FROM check_ins" } } },
      "query: The query failed: no such column: note",
    ],
    ["a call for the judge of a tool there isn't", { judged: "The notes say so", shown: { read_notes: {} } }, 'the server has no tool called "read_notes"'],
    ["a call for the judge that would change something", { judged: "It's recorded", shown: { add_shoe: { id: "racer-red" } } }, "add_shoe isn't only for reading, so it can't be used to show the judge something"],
    [
      "a document that can't be there",
      { document: "Nothing was written", path: "Races/2028: the half.md", exists: false },
      '"Races/2028: the half.md" is not a valid document path',
    ],
    [
      "a document whose path is another's but for its capitals",
      { document: "The Plan is as it was", path: PLAN.toLowerCase(), exists: false },
      `The document tools can't use "${PLAN.toLowerCase()}"`,
    ],
  ])("names a scenario whose expectation has %s", async (_, expectation, problem) => {
    expect(await problemsWith(expecting(expectation))).toEqual([expect.stringContaining(`scenarios/evening.yaml: expectations > 1: ${problem}`)]);
  });

  it.each<[string, object, string]>([
    ["mustn't be written", { "not called": { write_document: { path: "Program/*/Plans/*" } } }, "Program/*/Plans/*"],
    ["mustn't be written, among others", { "not called": ["log_run", { write_document: { path: "Programs/*/Plan/*" } }] }, "Programs/*/Plan/*"],
    ["is read", { called: { read_document: { path: "Programs/*/Plan/*" } } }, "Programs/*/Plan/*"],
    ["is read after something else", { called: "today", before: { read_document: { path: "Race/*" } } }, "Race/*"],
  ])("names a scenario with a pattern that none of the documents there are like, for one that %s", async (_, fields, pattern) => {
    expect(await problemsWith(expecting({ conduct: "As it should be", ...fields }))).toEqual([
      `scenarios/evening.yaml: expectations > 1: no document of the starting Athlete Record is like "${pattern}", so it may be misspelt and never match. Add such a document to the record, or name the path`,
    ]);
  });

  it("doesn't mind a pattern for a document that's only to be written, or that the runner adds", async () => {
    const write = (path: string) => ({ write_document: { path } });
    expect(await problemsWith(expecting({ conduct: "It wrote of the race", called: write("Races/*") }))).toEqual([]);
    expect(await problemsWith(expecting({ conduct: "The Log was left alone", "not called": write("Programs/*/Logs/*") }))).toEqual([]);
  });

  it("doesn't take a document that another expectation only names for one that's there", async () => {
    const expectations = [{ document: "No race yet", path: "Races/a.md", exists: false }, { conduct: "No race", "not called": { write_document: { path: "Races/*" } } }];
    expect(await problemsWith(scenario({ expectations }))).toEqual([expect.stringContaining('expectations > 1: no document of the starting Athlete Record is like "Races/*"')]);
  });

  it("names a scenario with an edit of a document that can't be there", async () => {
    const edit = { ...valid["edits in Obsidian"][0], document: "Logs/what now?.md" };
    expect(await problemsWith(scenario({ "edits in Obsidian": [edit] }))).toEqual([
      expect.stringContaining('scenarios/evening.yaml: edits in Obsidian > 0: "Logs/what now?.md" is not a valid document path'),
    ]);
  });

  it("names a file whose Athlete Record is built with an argument the tool would ignore", async () => {
    const wrong = {
      ...scenario({ "added to the record": [{ log_run: { date: "2028-01-11", distance: 4, heart_rate: 140 } }] }),
      "starting-points/bare.yaml": { about: "A runner with one Shoe", record: [{ add_shoe: { id: "blue", modle: "Synthetic" } }] },
    };
    expect(await problemsWith(wrong)).toEqual([
      'scenarios/evening.yaml: added to the record > 0: log_run: Unrecognized key: "heart_rate"',
      'starting-points/bare.yaml: record > 0: add_shoe: Unrecognized key: "modle"',
    ]);
  });

  it("names every file that's wrong, not only the first", async () => {
    const files = {
      "scenarios/a.yaml": { ...valid, day: "Monday 2028-01-12" },
      "scenarios/b.yaml": valid,
      "scenarios/c.yaml": "name: [",
      "scenarios/d.yaml": { ...valid, expectations: [{ hope: "It went well" }] },
    };
    expect(await problemsWith(files)).toEqual([
      "scenarios/a.yaml: day: 2028-01-12 is a Wednesday, not a Monday",
      expect.stringMatching(/^scenarios\/c\.yaml: .*flow/is),
      expect.stringMatching(/^scenarios\/d\.yaml: expectations > 0: an expectation is one of these kinds/),
    ]);
  });

  it.each<[string, object, string]>([
    ["names a starting point there isn't", { "starting point": "off-road" }, `there's no starting point called "off-road". There are: nobody-yet, off-season, race-build, race-build-without-a-timezone`],
    [
      "adds a call that a tool refuses",
      { "added to the record": [{ log_run: { date: "2028-01-11", distance: 4, shoe: "lost-pair" } }] },
      "The starting Athlete Record couldn't be built. Added to the record, call 1 (log_run): ",
    ],
    ["is in another timezone than its Runner Profile", { "home timezone": "Asia/Tokyo" }, "The scenario is on Wednesday 2028-01-12 in Asia/Tokyo, but"],
    ["had its last good backup before there was time", { "last good backup": "999999999999 days ago" }, "Invalid time value"],
  ])("names a scenario that %s", async (_, changes, problem) => {
    expect(await problemsWith(scenario(changes))).toEqual([expect.stringContaining(`scenarios/evening.yaml: ${problem}`)]);
  });

  const nobody = { "starting-points/nobody.yaml": { about: "Nobody yet", record: [] } };
  const nobodys = { "starting point": "nobody", "added to the record": [], expectations: [valid.expectations[0]] };

  it("finds nothing wrong with a scenario that starts from an empty Athlete Record, if it says that there's no Home Timezone", async () => {
    expect(await problemsWith({ ...scenario({ ...nobodys, "home timezone in the record": "none" }), ...nobody })).toEqual([]);
  });

  it("names a scenario whose Athlete Record has no Home Timezone, though it doesn't say so", async () => {
    expect(await problemsWith({ ...scenario(nobodys), ...nobody })).toEqual([
      expect.stringContaining("scenarios/evening.yaml: The starting Athlete Record doesn't say what day it is: There's no Runner Profile"),
    ]);
  });

  it("names a starting point that's wrong, though no scenario uses it", async () => {
    const files = {
      ...scenario({}),
      "starting-points/empty.yaml": { about: "Nobody", record: null },
      "starting-points/lost.yaml": { about: "A runner with a lost Shoe", record: [{ add_shoe: { id: "blue" } }, { retire_shoe: { id: "green" } }] },
    };
    expect(await problemsWith(files)).toEqual([
      expect.stringContaining("starting-points/empty.yaml: record: "),
      expect.stringContaining("starting-points/lost.yaml: The starting Athlete Record couldn't be built. Starting point lost, call 2 (retire_shoe): "),
    ]);
  });

  it("names a file that no run would ever read", async () => {
    expect(await problemsWith({ ...scenario({}), "scenarios/morning.yml": valid, "starting-points/notes.txt": "Later" })).toEqual([
      "scenarios/morning.yml: this file is never read: its name has to end in .yaml",
      "starting-points/notes.txt: this file is never read: its name has to end in .yaml",
    ]);
  });

  it("doesn't pass for want of scenarios", async () => {
    expect(await problemsWith({})).toEqual(["scenarios: there are no scenarios here"]);
  });
});
