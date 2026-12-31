// How a scenario file is read, and what's said about one that's wrong.
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { readScenarios } from "../acceptance/scenario";
import { temporaryFolder } from "./temporary-folder";

const valid = {
  name: "Good morning",
  "where the runner stands": "In the Base Phase.",
  day: "Wednesday 2028-01-12",
  time: "07:00",
  "home timezone": "America/Chicago",
  "starting point": "race-build",
  "the runner": { is: "Just up.", wants: "Today's workout.", "is done when": "They know it." },
  expectations: [{ record: "No Run", call: { query: { sql: "SELECT id FROM runs" } }, contains: { rows: [] } }],
};

/** Reads `file` as the scenario `morning`. */
function read(file: object | string) {
  const folder = temporaryFolder("scenarios");
  cpSync(join(import.meta.dirname, "../acceptance/starting-points"), join(folder, "starting-points"), { recursive: true });
  mkdirSync(join(folder, "scenarios"));
  writeFileSync(join(folder, "scenarios/morning.yaml"), typeof file === "string" ? file : stringify(file));
  return readScenarios(["morning"], folder)[0]!;
}

describe("a scenario's day and time", () => {
  it.each([
    ["in winter", "Wednesday 2028-01-12", "07:00", "America/Chicago", "2028-01-12T13:00:00.000Z"],
    ["in summer", "Wednesday 2028-07-12", "07:00", "America/Chicago", "2028-07-12T12:00:00.000Z"],
    ["just after the clocks went forward", "Sunday 2028-03-12", "03:00", "America/Chicago", "2028-03-12T08:00:00.000Z"],
    ["the first time round when the clocks go back", "Sunday 2028-11-05", "01:30", "America/Chicago", "2028-11-05T06:30:00.000Z"],
    ["on a day that's another one in UTC", "Wednesday 2028-01-12", "07:00", "Asia/Tokyo", "2028-01-11T22:00:00.000Z"],
  ])("are the runner's own %s", (_, day, time, timezone, instant) => {
    expect(read({ ...valid, day, time, "home timezone": timezone }).moment.instant.toISOString()).toBe(instant);
  });
});

describe("a scenario file that's wrong", () => {
  it.each([
    ["isn't YAML", "name: [", /flow/i],
    ["leaves something out", { ...valid, name: undefined }, /name: /],
    ["has an entry nobody knows", { ...valid, weather: "Rain" }, /weather/],
    ["has the wrong weekday", { ...valid, day: "Monday 2028-01-12" }, /day: 2028-01-12 is a Wednesday, not a Monday/],
    ["has a day that isn't one", { ...valid, day: "Wednesday 2028-02-30" }, /"2028-02-30" is not a calendar date/],
    ["has a time that isn't one", { ...valid, time: "7 am" }, /time: write HH:MM/],
    ["has a time the clocks skip", { ...valid, day: "Sunday 2028-03-12", time: "02:30" }, /time: the clocks skip 02:30/],
    ["has a timezone that isn't one", { ...valid, "home timezone": "CST" }, /home timezone: "CST" isn't an IANA timezone/],
    ["names no starting point there is", { ...valid, "starting point": "off-road" }, /no starting point called "off-road". There are: .*race-build/],
    ["doesn't say how old the last good backup is", { ...valid, "last good backup": "a while ago" }, /last good backup: write how many days ago/],
    ["has a last good backup from today", { ...valid, "last good backup": "0 days ago" }, /last good backup: write how many days ago/],
    [
      "has an edit at a point there isn't",
      { ...valid, "edits in Obsidian": [{ document: "Log.md", when: "later", "adds the line": "Hi" }] },
      /edits in Obsidian > 0 > when: write "the coach first writes to it"/,
    ],
    [
      "has an edit of what can't be a document",
      { ...valid, "edits in Obsidian": [{ document: "../Log.md", when: "the coach first writes to it", "adds the line": "Hi" }] },
      /edits in Obsidian > 0 > document: "..\/Log.md" is not a valid document path/,
    ],
    ["expects nothing", { ...valid, expectations: [] }, /expectations: /],
    ["has a kind of expectation there isn't", { ...valid, expectations: [{ hope: "It went well" }] }, /expectations > 0: an expectation is one of these kinds: record/],
    ["states nothing", { ...valid, expectations: [{ conversation: " " }] }, /expectations > 0 > conversation: /],
    ["has a Conversation expectation with more than its statement", { ...valid, expectations: [{ conversation: "Said hello", quote: "Hello" }] }, /quote/],
    ["leaves out what a kind needs", { ...valid, expectations: [{ record: "No Run", contains: {} }] }, /expectations > 0 > call: /],
    [
      "calls two tools at once",
      { ...valid, expectations: [{ record: "No Run", call: { list_shoes: {}, today: {} }, contains: {} }] },
      /expectations > 0 > call: a tool call is one tool's name/,
    ],
  ])("is named, with what's wrong, when it %s", (_, file, problem) => {
    expect(() => read(file)).toThrow(/^scenarios\/morning\.yaml: /);
    expect(() => read(file)).toThrow(problem);
  });
});
