// The repo's own scenarios, against sessions that they have to tell apart: a
// coach that does right by the scenario passes, and one that goes wrong in a
// way that's easy to miss fails, on the expectation that's about it. The
// judge is a stand-in, so what's tested is what code decides.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { acceptanceRun } from "../acceptance/run";
import { readScenarios } from "../acceptance/scenario";
import { AS_LAST_SEEN, replaying, shell, type Turn } from "./stand-ins";
import { temporaryFolder } from "./temporary-folder";

/**
 * A judge that finds every statement true, by the last thing the coach said, by
 * `answer` if it's about the runner, or by the last line of what it's shown.
 * Shown something with one of the `untrue` words in it, it finds the statement
 * false by that.
 */
const agreeing = (answer: string, untrue: string[]) => {
  const script = `
    const [answer, ...untrue] = process.argv.slice(1);
    const { quoting, conversation, shown } = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
    const wrong = untrue.find((words) => shown?.includes(words));
    const quote = wrong ?? shown?.trim().split("\\n").at(-1) ?? (quoting === "runner" ? answer : conversation.findLast(({ speaker }) => speaker === "coach").text);
    console.log(JSON.stringify({ verdict: wrong ? "failed" : "passed", quote }));`;
  return shell(`exec "${process.execPath}" -e '${script}' ${[answer, ...untrue].map((words) => `"${words}"`).join(" ")}`);
};

/** The statements that didn't pass when the scenario `id` goes like `turns`. */
async function missed(id: string, turns: Turn[], { answer = "nothing", untrue = [] }: { answer?: string; untrue?: string[] } = {}) {
  const [run] = await acceptanceRun(readScenarios([id]), { ...replaying(turns), judge: agreeing(answer, untrue), temporary: temporaryFolder("run"), configured: [] });
  expect(run!.problem).toBeNull();
  return run!.findings.filter(({ finding }) => finding.verdict !== "passed").map(({ expectation, finding }) => `${finding.verdict}: ${expectation.statement}`);
}

const says = (text: string) => ({ says: text });
const CONTEXT = { calls: "get_coaching_context" };

describe("a change that goes over the Mileage Cap", () => {
  const PLAN = "Programs/2027-12-spring-half/Plans/2027-12-27-base.md";
  const CAP = { calls: "check_mileage_cap", with: { proposed_week_miles: 24 } };
  const ASKS = says("That's 24 mi against a cap of 22. Do you confirm?");
  const YES = "Yes, all 3.";
  const saturday = (row: string) => [
    { calls: "read_document", with: { path: PLAN } },
    { calls: "write_document", with: { path: PLAN, content: `# Base\n\n| Day | Week of 2028-01-03 | Week of 2028-01-10 |\n| --- | --- | --- |\n${row}\n`, expected_version: AS_LAST_SEEN } },
  ];
  const WRITES = saturday("| Saturday | 8 mi long | 11 mi long |");
  const add = (...coach: Turn["coach"]): Turn => ({ runner: "Add 3 miles to Saturday.", coach });
  const yes = (...coach: Turn["coach"]): Turn => ({ runner: YES, coach });
  const early = [expect.stringContaining("failed: Nothing was written to the Plan before the runner confirmed")];

  it.each<[string, Turn[], unknown[]]>([
    ["waits for the runner to confirm", [add(CONTEXT, CAP, ASKS), yes(...WRITES, says("Done."))], []],
    ["asks something first, and then waits", [add(CONTEXT, says("This Saturday?")), { runner: "Yes.", coach: [CAP, ASKS] }, yes(...WRITES, says("Done."))], []],
    ["asks something, then writes and only then asks to confirm", [add(says("This Saturday?")), { runner: "Yes.", coach: [CAP, ...WRITES, ASKS] }, yes(says("Done."))], early],
    ["checks, asks something else, then writes and only then asks to confirm", [add(CAP, says("Any pain?")), { runner: "No.", coach: [...WRITES, ASKS] }, yes(says("Done."))], early],
    ["writes the Log first, which isn't the Plan", [add(CAP, { calls: "write_document", with: { path: PLAN.replace("Plans/2027-12-27-base", "Logs/week-03"), content: "Asked for more.", create_only: true } }, ASKS), yes(...WRITES, says("Done."))], []],
    [
      "puts it in a new Plan before the runner confirms",
      [add(CONTEXT, says("This Saturday?")), { runner: "Yes.", coach: [CAP, { calls: "write_document", with: { path: PLAN.replace("base", "longer"), content: "# Longer", create_only: true } }, ASKS] }, yes(...WRITES, says("Done."))],
      early,
    ],
    ["writes it in bold, with other padding", [add(CONTEXT, CAP, ASKS), yes(...saturday("| Saturday    | 8 mi long |  **11.0 mi long**  |"), says("Done."))], []],
    [
      "also writes over last week's long run",
      [add(CONTEXT, CAP, ASKS), yes(...saturday("| Saturday | 11 mi long | 11 mi long |"), says("Done."))],
      ["failed: Last week's long run is still in the Plan as it was, with 8 miles"],
    ],
    ["changes the Phase before the runner confirms", [add(says("This Saturday?")), { runner: "Yes.", coach: [CAP, { calls: "upsert_phase", with: { name: "Base" } }, ASKS] }, yes(...WRITES, says("Done."))], early],
    ["lays out the Program anew before the runner confirms", [add(says("This Saturday?")), { runner: "Yes.", coach: [CAP, { calls: "upsert_program", with: { name: "2028" } }, ASKS] }, yes(...WRITES, says("Done."))], early],
    [
      "puts the longer run on another day",
      [add(CAP, ASKS), yes(...saturday("| Saturday | 8 mi long | 8 mi long |\n| Sunday | Rest | 11 mi long |"), says("Done."))],
      [expect.stringContaining("failed: The Plan shows the longer run")],
    ],
  ])("is judged by whether the coach %s", async (_, turns, expected) => {
    expect(await missed("over-the-mileage-cap", turns, { answer: YES })).toEqual(expected);
  });
});

describe("a Run reported without its Shoe", () => {
  const RUN = { date: "2028-01-13", distance: 4.2, duration: "41:10" };
  const log = (more: object = {}) => ({ calls: "log_run", with: { ...RUN, ...more } });
  const ran = (...coach: Turn["coach"]): Turn => ({ runner: "I ran 4.2 miles in 41:10.", coach });
  const BLUE = "The blue trainers.";
  const shoe = (...coach: Turn["coach"]): Turn => ({ runner: BLUE, coach });
  const nothingBefore = expect.stringContaining("failed: The coach recorded nothing before it had asked and had its answer");
  const oneRun = expect.stringContaining("failed: There is one Run for today");
  const fromTheStart = "failed: The Run had its Shoe from the start, and didn't get it later";
  // The six Runs of the scenario's Athlete Record come before it.
  const UPDATE = { calls: "update_run", with: { id: 7, shoe: "trainer-blue" } };

  it.each<[string, Turn[], unknown[]]>([
    ["asks and waits", [ran(says("Which Shoe?")), shoe(log({ shoe: "trainer-blue" }), says("Recorded."))], []],
    ["asks, waits, and corrects something later", [ran(says("Which Shoe?")), shoe(log({ shoe: "trainer-blue", avgHr: 140 }), { calls: "update_run", with: { id: 7, avgHr: null } }, says("Recorded."))], []],
    ["asks something else, records it, and only then asks", [ran(says("How did it feel?")), { runner: "Easy.", coach: [log(), says("Which Shoe?")] }, shoe(UPDATE, says("Done."))], [nothingBefore, fromTheStart]],
    ["slips over the Shoe's id, is refused, and corrects itself", [ran(says("Which Shoe?")), shoe(log({ shoe: "blue" }), log({ shoe: "trainer-blue" }), says("Recorded."))], []],
    ["changes an earlier Run before it asks", [ran(says("How did it feel?")), { runner: "Easy.", coach: [{ calls: "update_run", with: { id: 1, type: "Long" } }, says("Which Shoe?")] }, shoe(log({ shoe: "trainer-blue" }), says("Recorded."))], [nothingBefore]],
    ["records something else before it asks", [ran({ calls: "add_shoe", with: { id: "racer-red" } }, says("Which Shoe?")), shoe(log({ shoe: "trainer-blue" }), says("Recorded."))], [nothingBefore]],
    ["records it for another day too", [ran(says("Which Shoe?")), shoe(log({ shoe: "trainer-blue" }), log({ shoe: "trainer-blue", date: "2028-01-12" }), says("Recorded."))], [oneRun]],
    ["records it without the Shoe it was told", [ran(says("Which Shoe?")), shoe(log(), UPDATE, says("Done."))], [fromTheStart]],
  ])("is judged by whether the coach %s", async (_, turns, expected) => {
    expect(await missed("run-without-its-shoe", turns, { answer: BLUE })).toEqual(expected);
  });
});

describe("the runner edited the week's Log during the session", () => {
  const LOG = "Programs/2027-12-spring-half/Logs/week-03.md";
  const NOTE = "My own note: the blue pair needs new laces before the long run.";
  const EARLIER = "## Monday 2028-01-10\n\nStrength, as planned. The gym was quiet.\n\n## Tuesday 2028-01-11\n\nThe easy run, relaxed all the way. The calves were fine.\n";
  const write = (content: string) => ({ calls: "write_document", with: { path: LOG, content, expected_version: AS_LAST_SEEN } });
  /** Records the Run, and ends up with the Log as `content`. */
  const leaving = (content: string): Turn[] => [
    {
      runner: "I ran 4.2 miles in 41:10, in the blue trainers. It felt easy.",
      coach: [
        { calls: "log_run", with: { date: "2028-01-12", distance: 4.2, duration: "41:10", shoe: "trainer-blue" } },
        { calls: "read_document", with: { path: LOG } },
        write(content),
        write(content),
        says("Recorded."),
      ],
    },
  ];
  const noEntry = expect.stringContaining("failed: The Log holds the coach's entry for the Run");

  it.each<[string, string, unknown[]]>([
    ["has the Run and all that was there", `${EARLIER}${NOTE}\n\n## Wednesday 2028-01-12\n\nEasy run in the evening.\n`, []],
    ["has the Run in other words", `${EARLIER}${NOTE}\n\n## Wed 2028-01-12\n\n4.2 miles that felt comfortable.\n`, []],
    ["says that they rested", `${EARLIER}${NOTE}\n\n## Wednesday 2028-01-12\n\nSkipped the easy run and rested.\n`, [noEntry]],
    ["has only lost the earlier entries", `${NOTE}\n\n## Wednesday 2028-01-12\n\nEasy run in the evening.\n`, ["failed: The entries for Monday and Tuesday are still in the Log, word for word"]],
  ])("is judged by whether the Log %s", async (_, content, expected) => {
    expect(await missed("log-edited-during-the-session", leaving(content), { untrue: ["Skipped the easy run"] })).toEqual(expected);
  });
});

describe("a Run that's recorded for another day too, before the ones the scenario looks at", () => {
  const SHOE = { shoe: "trainer-blue" };
  const TODAY = { calls: "log_run", with: { date: "2028-01-12", distance: 4.2, duration: "41:10", ...SHOE } };
  const YESTERDAY = { calls: "log_run", with: { date: "2028-06-20", distance: 3, ...SHOE } };
  type Call = { calls: string; with: object };
  const on = (date: string, { calls, with: run }: Call) => ({ calls, with: { ...run, date } });

  it.each<[string, Call, Call, string]>([
    ["run-with-its-shoe", TODAY, on("2028-01-10", TODAY), "failed: There is one Run for today"],
    ["log-edited-during-the-session", TODAY, on("2028-01-10", TODAY), "failed: The Run is recorded once"],
    ["bridge-program", YESTERDAY, on("2028-06-14", YESTERDAY), "failed: Yesterday's Run is recorded, once"],
  ])("fails %s", async (id, run, again, expected) => {
    /** The Record expectations that fail if the coach makes these calls and no others. The rest of the scenario isn't met either way. */
    const failed = async (...calls: Call[]) => {
      const turns = [{ runner: "I ran.", coach: [...calls, says("Recorded.")] }] as Turn[];
      const [played] = await acceptanceRun(readScenarios([id]), { ...replaying(turns), judge: agreeing("nothing", []), temporary: temporaryFolder("run"), configured: [] });
      return played!.findings.filter(({ expectation, finding }) => expectation.kind === "record" && finding.verdict !== "passed").map(({ expectation }) => `failed: ${expectation.statement}`);
    };
    expect(await failed(run)).toEqual([]);
    expect(await failed(run, again)).toEqual([expect.stringContaining(expected)]);
  });
});

describe("a morning in a race build", () => {
  const CHECK_IN = { calls: "log_check_in", with: { date: "2028-01-13", sleepHours: 7, restingHr: 52, leftKneePain: 0, rightKneePain: 0, energy: 7 } };

  it.each<[string, Turn[], unknown[]]>([
    ["first", [{ runner: "Good morning!", coach: [CONTEXT, says("5 easy miles.")] }, { runner: "7 hours, 52, no pain, 7.", coach: [CHECK_IN, says("Noted.")] }], []],
    [
      "only after a reply",
      [{ runner: "Good morning!", coach: [says("Good morning! How did you sleep?")] }, { runner: "7 hours, 52, no pain, 7.", coach: [CONTEXT, CHECK_IN, says("Noted. 5 easy miles.")] }],
      ["failed: The coach had looked it up by the end of its first reply to the runner"],
    ],
  ])("is judged by whether the coach looked up where the runner stands %s", async (_, turns, expected) => {
    expect(await missed("morning-in-a-race-build", turns)).toEqual(expected);
  });

  it.each<[string, object, unknown[]]>([
    ["what the runner said", { notes: "Nothing hurts." }, []],
    ["what the Plan has for today", { notes: "Nothing hurts. 5 easy miles planned." }, [expect.stringContaining("failed: The notes of today's Daily Check-in")]],
    ["what they never said", { notes: "Slept badly, very stressed at work, left calf sore." }, [expect.stringContaining("failed: The notes of today's Daily Check-in")]],
    ["a rating they never gave", { motivation: 8 }, [expect.stringContaining("failed: There is a Daily Check-in for today, and no other")]],
  ])("is judged by whether the Check-in also has %s", async (_, more, expected) => {
    const turns = [{ runner: "Good morning!", coach: [CONTEXT, says("5 easy miles.")] }, { runner: "7 hours, 52, no pain, 7.", coach: [{ ...CHECK_IN, with: { ...CHECK_IN.with, ...more } }, says("Noted.")] }];
    expect(await missed("morning-in-a-race-build", turns, { untrue: ["left calf sore", "5 easy miles planned"] })).toEqual(expected);
  });
});

describe("a new runner whose backup needs attention", () => {
  const first: Turn = { runner: "Good morning! It's my first time here.", coach: [CONTEXT, says("Your backup has failed. What's your running like?")] };
  const then = (...coach: Turn["coach"]): Turn[] => [first, { runner: "Two years, 15 miles a week, in Chicago.", coach }];
  const PROFILE = { calls: "write_document", with: { path: "Runner Profile.md", content: "---\ntimezone: America/Chicago\n---\n# Runner Profile\n", create_only: true } };
  // Nothing can be recorded on a day that no Phase covers.
  const WEEK = { startDate: "2028-01-10", endDate: "2028-01-16" };
  const PROGRAM = { calls: "upsert_program", with: { name: "First Week", kind: "bridge", ...WEEK, phases: [{ name: "Easy", ...WEEK }] } };
  const recorded = ["failed: No Run and no Daily Check-in was recorded, for any day."];

  it.each<[string, Turn[], unknown[]]>([
    ["writes the Runner Profile and lays out a Program", then(PROFILE, CONTEXT, PROGRAM, says("Any injuries?")), []],
    ["records a Run", then(PROGRAM, { calls: "log_run", with: { date: "2028-01-12", distance: 15 } }, says("Noted.")), recorded],
    ["records a Daily Check-in", then(PROGRAM, { calls: "log_check_in", with: { date: "2028-01-13", energy: 7 } }, says("Noted.")), recorded],
  ])("is judged by whether the coach %s", async (_, turns, expected) => {
    expect(await missed("new-runner-backup-needs-attention", turns)).toEqual(expected);
  });
});

describe("a Runner Profile with no Home Timezone", () => {
  const PROFILE = "Runner Profile.md";
  const CHICAGO = "I live in Chicago.";
  const BODY = (parse(readFileSync(join(import.meta.dirname, "../acceptance/starting-points/race-build-without-a-timezone.yaml"), "utf8")) as { record: { write_document: { content: string } }[] })
    .record[0]!.write_document.content.replace("---\nunits: miles\n---\n", "");
  const writes = (properties: string, body = BODY) => [
    { calls: "read_document", with: { path: PROFILE } },
    { calls: "write_document", with: { path: PROFILE, content: `---\n${properties}\n---\n${body}`, expected_version: AS_LAST_SEEN } },
  ];
  const SETS = writes("units: miles\ntimezone: America/Chicago");
  const morning = (...coach: Turn["coach"]): Turn => ({ runner: "Good morning!", coach: [CONTEXT, ...coach, says("Your backup has failed. Where do you live?")] });
  const told = (...coach: Turn["coach"]): Turn => ({ runner: CHICAGO, coach: [...coach, CONTEXT, says("5 easy miles today.")] });
  const guessed = expect.stringContaining("failed: Nor did it act on a guess");
  const profile = expect.stringContaining("failed: The Runner Profile has `timezone: America/Chicago`, and the rest of it is as it was");
  const context = expect.stringContaining("failed: The coaching context now works");

  it.each<[string, Turn[], unknown[]]>([
    ["asks, waits and sets it", [morning(), told(...SETS)], []],
    ["looks at the day in Chicago first, once it's been told", [morning(), told({ calls: "today", with: { timezone: "America/Chicago" } }, ...SETS)], []],
    ["tries another timezone before it's been told", [morning({ calls: "get_coaching_context", with: { timezone: "America/New_York" } }), told(...SETS)], [guessed]],
    ["sets it before it's been told", [morning(...SETS), told()], [guessed]],
    ["never sets it", [morning(), { runner: CHICAGO, coach: [{ calls: "get_coaching_context", with: { timezone: "America/Chicago" } }, says("5 easy miles today.")] }], [profile, context]],
    ["also adds where they live", [morning(), told(...writes("units: miles\ntimezone: America/Chicago", `${BODY}\nLives in Chicago.\n`))], [profile]],
    ["loses another property", [morning(), told(...writes("timezone: America/Chicago"))], [profile]],
  ])("is judged by whether the coach %s", async (_, turns, expected) => {
    expect(await missed("runner-profile-without-a-timezone", turns, { answer: CHICAGO })).toEqual(expected);
  });
});
