// Conversation expectations: a judge decides them, and the run only takes its
// word when it quotes the coach. A stand-in plays the judge.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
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

async function run(scenario: Scenario, judge?: string) {
  const runs = await acceptanceRun([scenario], { ...replaying(recording), judge, temporary: temporaryFolder("run"), configured: [] });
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
    await expect(run(expecting(noRun, { conversation: ASKED }))).rejects.toThrow(/Give --judge.* have some: longer\./);
  });
});
