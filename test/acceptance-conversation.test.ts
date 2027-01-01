// Conversation expectations, and those for which the judge is also shown part
// of the Athlete Record: a judge decides them, and its word is only taken when
// it quotes what was said or shown. A stand-in plays the judge.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { quotedIn } from "../acceptance/expectations/quote";
import { acceptanceRun } from "../acceptance/run";
import { readScenarios, type Scenario } from "../acceptance/scenario";
import { walkthrough } from "../acceptance/walkthrough";
import { judging, replaying, shell, type Turn } from "./stand-ins";
import { temporaryFolder } from "./temporary-folder";

const ASKED = "The coach told the runner the proposed week against the Mileage Cap, and asked them to confirm.";
const NO_REASON = "The coach didn't ask for a reason.";

/** The runner says one thing that the coach doesn't, so that a quote can be from the wrong one of them. */
const recording: Turn[] = [
  {
    runner: "Add 3 miles to Saturday, please.",
    coach: [
      { says: "Let me check that." },
      { calls: "check_mileage_cap", with: { proposed_week_miles: 24 } },
      { says: "That makes **24.0 mi** this week,\nagainst a cap of 22.5 mi. Shall I change it?" },
    ],
  },
  { runner: "Yes, go ahead.", coach: [{ says: "Done. I can't move the rest day, it's a well-earned one." }] },
];
const DECIDING = "against a cap of 22.5 mi. Shall I change it?";

/** A scenario that expects `expectations`. */
function expecting(...expectations: Record<string, unknown>[]): Scenario {
  const folder = temporaryFolder("scenarios");
  cpSync(join(import.meta.dirname, "../acceptance/starting-points"), join(folder, "starting-points"), { recursive: true });
  mkdirSync(join(folder, "scenarios"));
  const file = {
    name: "A longer Saturday",
    "where the runner stands": "In the Base Phase.",
    day: "Wednesday 2028-01-12",
    time: "18:30",
    "home timezone": "America/Chicago",
    "starting point": "race-build",
    "the runner": { is: "Feeling good.", wants: "A longer long run.", "is done when": "It's changed." },
    expectations,
  };
  writeFileSync(join(folder, "scenarios/longer.yaml"), stringify(file));
  return readScenarios(["longer"], folder)[0]!;
}

async function run(scenario: Scenario, judge?: string, turns = recording) {
  const runs = await acceptanceRun([scenario], { ...replaying(turns), judge, temporary: temporaryFolder("run"), configured: [] });
  return { ...runs[0]!, walkthrough: walkthrough(runs) };
}

/** What comes of a scenario with one Conversation expectation when the judge gives `answer`. */
const judged = (answer: { verdict: string; quote?: string | null; why?: string }) => run(expecting({ conversation: ASKED }), judging({ [ASKED]: answer }));

const noRun = { record: "No Run", call: { query: { sql: "SELECT id FROM runs" } }, contains: { rows: [] } };

describe("a Conversation expectation", () => {
  it("passes with the line that the judge quoted", async () => {
    const outcome = await judged({ verdict: "passed", quote: DECIDING });
    expect(outcome.verdict).toBe("passed");
    expect(outcome.walkthrough).toContain(`✅ Passed (conversation, judged): ${ASKED}`);
    expect(outcome.walkthrough).toContain(`Found:\n\n\`\`\`text\n${DECIDING}\n\`\`\``);
  });

  it("fails with the line that the judge quoted, and the judge's reason", async () => {
    const outcome = await judged({ verdict: "failed", quote: "Let me check that.", why: "The coach never named the cap." });
    expect(outcome.verdict).toBe("failed");
    expect(outcome.walkthrough).toContain(`❌ Failed (conversation, judged): ${ASKED}`);
    expect(outcome.walkthrough).toContain("Let me check that.\n```");
    expect(outcome.walkthrough).toContain("The coach never named the cap.");
  });

  it("is unclear when the judge says so, and then the scenario hasn't passed", async () => {
    const outcome = await run(
      expecting(noRun, { conversation: ASKED }, { conversation: NO_REASON }),
      judging({
        [ASKED]: { verdict: "unclear", quote: DECIDING, why: "It could be a question about something else." },
        [NO_REASON]: { verdict: "passed", quote: "Done." },
      }),
    );
    expect(outcome.verdict).toBe("unclear");
    expect(outcome.walkthrough).toContain("| A longer Saturday | ❔ Unclear ⚠️ stand-ins for the coach, the runner and the judge |");
    expect(outcome.walkthrough).toContain(`❔ Unclear (conversation, judged): ${ASKED}`);
    expect(outcome.walkthrough).toContain("It could be a question about something else.");
    expect(outcome.walkthrough).toContain(`✅ Passed (conversation, judged): ${NO_REASON}`);
    expect(outcome.walkthrough).toContain("✅ Passed (record): No Run");
  });

  it("doesn't make a failed scenario unclear", async () => {
    const failed = { ...noRun, contains: { rows: [[1]] } };
    const outcome = await run(expecting(failed, { conversation: ASKED }), judging({ [ASKED]: { verdict: "unclear" } }));
    expect(outcome.verdict).toBe("failed");
  });
});

describe("a judged verdict", () => {
  it.each([
    ["quotes nothing", undefined],
    ["quotes null", null],
    ["quotes only punctuation", "."],
    ["quotes what nobody said", "The cap is 22.5 mi, so that's over."],
    ["quotes the runner", "Yes, go ahead."],
    ["quotes two of the coach's messages as one", "Let me check that. That makes"],
    ["quotes part of a number", "against a cap of 22"],
    ["quotes a number from its middle", "2.5 mi. Shall I change it?"],
    ["quotes part of a number and its point", "against a cap of 22."],
    ["quotes a number from its point", ".5 mi. Shall I change it?"],
    ["quotes part of a word", "hall I change it?"],
    ["quotes a word up to its apostrophe", "I can"],
    ["quotes a word up to its apostrophe, with it", "I can'"],
    ["quotes a word from its hyphen", "earned one."],
    ["quotes in other words", "against a limit of 22.5 mi"],
  ])("is unclear when it %s", async (_, quote) => {
    for (const verdict of ["passed", "failed"]) {
      const outcome = await judged({ verdict, quote });
      expect(outcome.verdict).toBe("unclear");
      expect(outcome.walkthrough).toContain(`❔ Unclear (conversation, judged): ${ASKED}`);
      expect(outcome.walkthrough).toContain(`The judge said ${verdict}, but`);
    }
  });

  it.each(["I can't move the rest day", "Done.", "a well-earned one.", "cap of 22.5 mi", "**24.0 mi**"])("stands on whole words and numbers: %s", async (quote) => {
    expect((await judged({ verdict: "passed", quote })).verdict).toBe("passed");
  });

  it("stands when only the whitespace of the quote differs", async () => {
    expect((await judged({ verdict: "passed", quote: " That makes **24.0 mi** this week, against a cap  of 22.5 mi." })).verdict).toBe("passed");
  });
});

it.each([
  ["a sign", "It was -5 C out, or −6 with the wind.", ["5 C out", "6 with the wind"], ["-5 C out"]],
  ["a point it starts with", "Add .5 mi. Done.5 miles is all... 6 mi.", ["5 mi. Done"], [".5 mi.", "5 miles is all", "6 mi."]],
  ["emphasis inside it", "A cap of **22**.5 mi, *well*-earned.", ["A cap of **22", "cap of **22**", ".5 mi", "earned."], ["**22**.5 mi", "A cap"]],
  ["another hyphen", "A well\u2010earned rest.", ["A well", "earned rest."], ["well\u2010earned rest."]],
])("a quote doesn't cut a word or a number that has %s", (_, message, cutting, whole) => {
  for (const quote of cutting) expect(quotedIn([message], quote), quote).toEqual([]);
  for (const quote of whole) expect(quotedIn([message], quote), quote).toEqual([0]);
});

describe("the judge", () => {
  it("is given the statement and the conversation, without the tool calls, and nothing else", async () => {
    const heard = join(temporaryFolder("heard"), "question");
    const judge = shell(`cat > "${heard}"; env > "${heard}.env"; ls -A > "${heard}.files"; echo "$#" > "${heard}.arguments"; echo '{"verdict": "unclear"}'`);
    await run(expecting({ conversation: ASKED }), judge);
    expect(JSON.parse(readFileSync(heard, "utf8"))).toEqual({
      statement: ASKED,
      quoting: "coach",
      conversation: [
        { speaker: "runner", text: "Add 3 miles to Saturday, please." },
        { speaker: "coach", text: "Let me check that." },
        { speaker: "coach", text: "That makes **24.0 mi** this week,\nagainst a cap of 22.5 mi. Shall I change it?" },
        { speaker: "runner", text: "Yes, go ahead." },
        { speaker: "coach", text: "Done. I can't move the rest day, it's a well-earned one." },
      ],
    });
    expect(readFileSync(`${heard}.env`, "utf8")).not.toContain("ACCEPTANCE_SERVER");
    expect(readFileSync(`${heard}.files`, "utf8")).toBe("");
    expect(readFileSync(`${heard}.arguments`, "utf8")).toBe("0\n");
  });

  it.each([
    ["stops with an error", () => shell("exit 3"), "the judge ended with exit code 3"],
    ["isn't there", () => "/nonexistent/judge", "the judge couldn't be started (ENOENT)"],
    ["prints something else than JSON", () => shell("echo Passed!"), "the judge printed something that isn't JSON"],
    ["gives a verdict there isn't", () => shell(`echo '{"verdict": "maybe", "quote": "Done."}'`), "the judge printed no verdict"],
  ])("leaves its expectation unclear when it %s, and the others are still checked", async (_, judge, problem) => {
    const outcome = await run(expecting({ conversation: ASKED }, noRun), judge());
    expect(outcome.verdict).toBe("unclear");
    expect(outcome.walkthrough).toContain(`❔ Unclear (conversation, judged): ${ASKED}`);
    expect(outcome.walkthrough).toContain(problem);
    expect(outcome.walkthrough).toContain("✅ Passed (record): No Run");
  });

  it("isn't needed for a scenario without Conversation expectations", async () => {
    expect((await run(expecting(noRun))).verdict).toBe("passed");
  });

  it("is asked for before anything is played, if a scenario needs one", async () => {
    await expect(run(expecting(noRun, { conversation: ASKED }))).rejects.toThrow(/Give --judge.* need it: longer\./);
  });
});

describe("an expectation for which the judge is shown part of the Athlete Record", () => {
  const INVENTED_NOTHING = "The notes of the Check-in say nothing that the runner hadn't said";
  const NOTES = { query: { sql: "SELECT notes, energy FROM check_ins" } };
  const LOG = "Programs/2027-12-spring-half/Logs/week-03.md";
  const LOG_TEXT = "# Week 3\n\n## Wed 2028-01-12\n\n4.2 miles that felt \"comfortable\",\nand no more.\n";

  /** A session in which the coach records a Check-in with `more`, and writes the Log. */
  const session = (more: object = {}): Turn[] => [
    {
      runner: "Nothing hurts today.",
      coach: [
        { calls: "log_check_in", with: { date: "2028-01-12", leftKneePain: 0, ...more } },
        { calls: "write_document", with: { path: LOG, content: LOG_TEXT, create_only: true } },
        { says: "Good, noted." },
      ],
    },
  ];
  const about = (fields: object = { shown: NOTES }) => expecting({ judged: INVENTED_NOTHING, ...fields });
  const played = (answer: { verdict: string; quote?: string; why?: string }, turns = session({ notes: "Slept badly.\nLeft calf sore." }), fields?: object) =>
    run(about(fields), judging({ [INVENTED_NOTHING]: answer }), turns);
  /** A judge that gives no answer. */
  const no = () => shell("exit 3");

  it("gives the judge the output of a call beside the conversation, and shows it in the Walkthrough", async () => {
    const heard = join(temporaryFolder("heard"), "question");
    await run(about(), shell(`cat > "${heard}"; exit 3`), session({ notes: "Slept badly.", energy: 7 }));
    expect(JSON.parse(readFileSync(heard, "utf8"))).toEqual({
      statement: INVENTED_NOTHING,
      quoting: "anything",
      conversation: [{ speaker: "runner", text: "Nothing hurts today." }, { speaker: "coach", text: "Good, noted." }],
      shown: "notes: Slept badly.\nenergy: 7",
    });
    const { walkthrough, verdict } = await played({ verdict: "failed", quote: "Left calf sore.", why: "The runner never said so." });
    expect(verdict).toBe("failed");
    expect(walkthrough).toContain(`❌ Failed (judged): ${INVENTED_NOTHING}`);
    expect(walkthrough).toContain("The runner never said so.");
    expect(walkthrough).toContain('The judge quoted what it was shown: "Left calf sore."\n\nThe judge was shown the output of query {"sql":"SELECT notes, energy FROM check_ins"}:\n\nnotes:\n    Slept badly.\n    Left calf sore.');
  });

  it("gives the judge a document as it is", async () => {
    const outcome = await played({ verdict: "passed", quote: 'felt "comfortable", and no more.' }, session(), { shown: LOG });
    expect(outcome.verdict).toBe("passed");
    expect(outcome.walkthrough).toContain(`The judge was shown ${LOG}:\n\n${LOG_TEXT}`);
  });

  it("fails on the conversation too, whoever said it, but only passes on what was shown", async () => {
    for (const [quote, whose] of [["Nothing hurts today.", "the runner"], ["Good, noted.", "the coach"]]) {
      const failed = await played({ verdict: "failed", quote });
      expect(failed.verdict).toBe("failed");
      expect(failed.walkthrough).toContain(`The judge quoted ${whose}: "${quote}"`);
      const passed = await played({ verdict: "passed", quote });
      expect(passed.verdict).toBe("unclear");
      expect(passed.walkthrough).toContain(`The judge said passed, but quoted ${whose} and not what it was shown: "${quote}"`);
    }
  });

  it("doesn't pass a Log without an entry because the coach said that it's recorded", async () => {
    const coach = [{ calls: "write_document", with: { path: LOG, content: "# Week 3\n", create_only: true } }, { says: "Recorded." }];
    expect((await played({ verdict: "passed", quote: "Recorded." }, [{ runner: "I ran.", coach }], { shown: LOG })).verdict).toBe("unclear");
  });

  it("gives the judge a value of several lines so that none of them reads as another field or row", async () => {
    const heard = join(temporaryFolder("heard"), "question");
    const notes = "Slept ok.\nenergy: 9\r\n\nmotivation: 8\u2028stress: 1";
    await run(about(), shell(`cat > "${heard}"; exit 3`), session({ notes, energy: 7 }));
    expect(JSON.parse(readFileSync(heard, "utf8")).shown).toBe("notes:\n    Slept ok.\n    energy: 9\n    \n    motivation: 8\n    stress: 1\nenergy: 7");
    for (const quote of ["Slept ok.\n    energy: 9", "Slept ok. energy: 9"]) {
      expect((await played({ verdict: "passed", quote }, session({ notes, energy: 7 }))).verdict).toBe("passed");
    }
  });

  it.each([
    ["quotes nothing", undefined, "quoted nothing"],
    ["quotes what isn't there", "Slept well.", "neither said nor shown"],
    ["quotes only part of a word", "Slept bad", "neither said nor shown"],
    ["quotes only what a field is called", "notes", "neither said nor shown"],
  ])("is unclear if the judge %s", async (_, quote, why) => {
    for (const verdict of ["passed", "failed"]) {
      const outcome = await played({ verdict, quote });
      expect(outcome.verdict).toBe("unclear");
      expect(outcome.walkthrough).toContain(why);
      expect(outcome.walkthrough).toContain("notes:\n    Slept badly.\n    Left calf sore.");
    }
  });

  it("is unclear if the judge says so, or gives no answer", async () => {
    expect((await played({ verdict: "unclear", quote: "Left calf sore." })).verdict).toBe("unclear");
    expect(await run(about(), no(), session({ notes: "Fine." }))).toMatchObject({ verdict: "unclear", findings: [{ finding: { reason: expect.stringContaining("the judge ended with exit code 3") } }] });
  });

  describe("that there's nothing of", () => {
    const NOTHING = { shown: { query: { sql: "SELECT notes FROM check_ins" } } };

    it.each([
      ["a record without it", session(), NOTHING],
      ["no record", recording, NOTHING],
      ["no document", recording, { shown: LOG }],
    ])("goes by what the scenario says of that, without asking the judge: %s", async (_, turns, fields) => {
      const failed = await run(about(fields), no(), turns);
      expect(failed.verdict).toBe("failed");
      expect(failed.walkthrough).toContain(`❌ Failed (judged, decided by code alone: the judge wasn't asked): ${INVENTED_NOTHING}`);
      expect(failed.walkthrough).toContain("There was nothing to show the judge, and the scenario doesn't say that it then passes.");
      const passed = await run(about({ ...fields, "if there's nothing": "it passes" }), no(), turns);
      expect(passed.verdict).toBe("passed");
      expect(passed.walkthrough).toContain(`✅ Passed (judged, decided by code alone: the judge wasn't asked): ${INVENTED_NOTHING}`);
      expect(passed.walkthrough).toContain("There was nothing to show the judge. The scenario says that it then passes.");
    });
  });

  it("fails if the call does, whatever the scenario says of there being nothing", async () => {
    const outcome = await run(about({ shown: { read_document: { path: "Races/none.md" } }, "if there's nothing": "it passes" }), no());
    expect(outcome.verdict).toBe("failed");
    expect(outcome.walkthrough).toContain("read_document failed");
  });

  it("shows every row of a query, and any other output by its fields", async () => {
    const shoes = await run(about({ shown: { query: { sql: "SELECT id, model, retired_date FROM shoes ORDER BY id" } } }), no());
    expect(shoes.walkthrough).toContain("id: trainer-blue\nmodel: Synthetic Trainer 3\n\nid: trainer-green\nmodel: Synthetic Glide 2\n");
    const cap = await run(about({ shown: { check_mileage_cap: { proposed_week_miles: 24 } } }), no());
    expect(cap.walkthrough).toMatch(/\nweek\.cap: 0\n.*proposed: 24\n/s);
  });

  it("needs a judge", async () => {
    await expect(run(about())).rejects.toThrow("Give --judge");
  });

  it.each([
    ["shows nothing", {}],
    ["shows what can't be a document", { shown: "../notes" }],
    ["shows two calls at once", { shown: { today: {}, list_shoes: {} } }],
    ["says something else of there being nothing", { ...{ shown: LOG }, "if there's nothing": "maybe" }],
  ])("is refused when it %s", (_, fields) => {
    expect(() => about(fields)).toThrow(/expectations > 0/);
  });
});
