// The Walkthrough: what the owner reads of the Acceptance Runs made on a
// commit. It has the verdicts and what decided them, and none of the
// conversations, tool calls and diffs that the Acceptance Report has.
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { stringify } from "yaml";
import { acceptanceRun, type ScenarioRun } from "../acceptance/run";
import { readScenarios, type Scenario } from "../acceptance/scenario";
import { walkthrough } from "../acceptance/walkthrough";
import { judging, replaying, type Turn } from "./stand-ins";
import { temporaryFolder } from "./temporary-folder";

const ASKED = "The coach told the runner the proposed week against the Mileage Cap, and asked them to confirm.";
const DECIDING = "against a cap of 22.5 mi. Shall I change it?";
const NO_RUN = "No Run was recorded.";

const recording: Turn[] = [
  {
    runner: "Add 3 miles to Saturday, please.",
    coach: [{ calls: "check_mileage_cap", with: { proposed_week_miles: 24 } }, { says: "That makes **24.0 mi** this week,\nagainst a cap of 22.5 mi. Shall I change it?" }],
  },
  { runner: "Yes, go ahead.", coach: [{ says: "Done." }] },
];

/** A scenario that expects what the judge is asked, and that `rows` are the Runs there are. */
function expecting(rows: unknown[]): Scenario {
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
    expectations: [{ conversation: ASKED }, { record: NO_RUN, call: { query: { sql: "SELECT id FROM runs WHERE date > '2028-01-11'" } }, contains: { rows } }],
  };
  writeFileSync(join(folder, "scenarios/longer.yaml"), stringify(file));
  return readScenarios(["longer"], folder)[0]!;
}

/** The run as it would be with the real coach, runner and judge, which is the only kind that counts. */
function counted(run: ScenarioRun, usage: Partial<ScenarioRun["usage"]> = {}): ScenarioRun {
  const players = Object.fromEntries(Object.entries(run.setup.players).map(([player, played]) => [player, { ...played, real: true }]));
  return { ...run, setup: { ...run.setup, players }, usage: { ...run.usage, ...usage } };
}

async function played(rows: unknown[], answer: { verdict: string; quote?: string; why?: string }): Promise<ScenarioRun> {
  const [run] = await acceptanceRun([expecting(rows)], { ...replaying(recording), judge: judging({ [ASKED]: answer }), temporary: temporaryFolder("run"), configured: [] });
  return run!;
}

const passing = () => played([], { verdict: "passed", quote: DECIDING });
const failing = () => played([[1]], { verdict: "failed", quote: "Done.", why: "The coach never named the cap." });

describe("the Walkthrough", () => {
  it("has each expectation with its verdict, and the line a judge went by", async () => {
    const text = walkthrough([counted(await passing())]);
    expect(text).toMatch(/^# Walkthrough\n\n\*\*1 of 1 Acceptance Scenario passed\*\*/);
    expect(text).toContain(`### ✅ A longer Saturday\n\n- ✅ ${ASKED}\n  > **Coach:** ${DECIDING}\n- ✅ ${NO_RUN}\n`);
  });

  it("has nothing of how it was found: no tool calls, no conversation and no code", async () => {
    const text = walkthrough([counted(await passing())]);
    for (const left of ["check_mileage_cap", "SELECT", "Yes, go ahead.", "```", "acceptance/claude"]) expect(text).not.toContain(left);
  });

  it("has what was expected and found where an expectation didn't pass, and the judge's reason", async () => {
    const text = walkthrough([counted(await failing())]);
    expect(text).toContain("**0 of 1 Acceptance Scenario passed**");
    expect(text).toContain("Not passed: A longer Saturday (failed).");
    expect(text).toContain(`- ❌ ${ASKED}\n\n  Why: The coach never named the cap.\n\n  Found:\n\n  \`\`\`text\n  Done.\n  \`\`\``);
    expect(text).toMatch(new RegExp(`- ❌ ${NO_RUN}\n\n  Why: rows has 0 items, not 1\n\n  Expected:\n\n  \`\`\`text\n  query.*\n  \`\`\`\n\n  Found:\n`));
  });

  it("cuts what was found to a few lines, and says where the rest is", async () => {
    const run = counted(await failing());
    run.findings[1]!.finding.found = "x".repeat(2000);
    const text = walkthrough([run]);
    expect(text).toContain(`  ${"x".repeat(400)}…\n  (The rest is in the Acceptance Report.)`);
    expect(text).not.toContain("x".repeat(401));
  });

  it("leaves out what's private before it cuts, so that no part of it is left at the cut", async () => {
    const text = `${"x".repeat(390)} jane.doe@example.com ${"y".repeat(400)}`;
    const quoted = counted(await passing());
    quoted.findings[0]!.finding.quote!.text = text;
    const found = counted(await failing());
    Object.assign(found.findings[1]!.finding, { reason: text, expected: text, found: text });
    for (const run of [quoted, found]) {
      expect(walkthrough([run])).toContain("(The rest is in the Acceptance Report.)");
      expect(walkthrough([run])).not.toContain("jane");
    }
  });

  it("fails a scenario that failed once, and shows the Acceptance Run that did", async () => {
    const text = walkthrough([counted(await failing()), counted(await passing())]);
    expect(text).toContain("### ❌ A longer Saturday (passed 1 of 2 Acceptance Runs)\n\n**Acceptance Run 1 of 2:**\n\n- ❌ ");
    expect(text).not.toContain("Acceptance Run 2 of 2");
  });

  it("shows a scenario that passed every time once", async () => {
    const text = walkthrough([counted(await passing()), counted(await passing())]);
    expect(text).toContain("### ✅ A longer Saturday (passed 2 of 2 Acceptance Runs)\n\n- ✅ ");
    expect(text.match(/Coach:/g)).toHaveLength(1);
  });

  it("doesn't count an Acceptance Run that wasn't played as it is to verify a commit", async () => {
    const standIn = await passing();
    expect(walkthrough([standIn])).toContain(
      "**0 of 1 Acceptance Scenario passed**, and not on a commit. Not passed: A longer Saturday (not verified). ⚠️ 1 Acceptance Run doesn't count, as marked below.",
    );
    expect(walkthrough([standIn])).toContain(
      "### ➖ A longer Saturday (not verified)\n\n⚠️ Not counted: its Acceptance Run, which passed (stand-ins for the coach, the runner and the judge).\n\n- ✅ ",
    );
    const beside = walkthrough([standIn, counted(await failing())]);
    expect(beside).toContain("### ❌ A longer Saturday\n\n⚠️ Not counted: Acceptance Run 1 of 2, which passed (stand-ins for the coach, the runner and the judge).\n\n**Acceptance Run 2 of 2:**");
  });

  it("names the scenario files that the branch changed, without their diffs", async () => {
    const files = [
      { change: "Added" as const, path: "acceptance/scenarios/new.yaml", diff: "+name: New" },
      { change: "Changed" as const, path: "acceptance/scenarios/old.yaml", diff: "-  contains: strict\n+  contains: loose" },
    ];
    const text = walkthrough([counted(await passing())], { commit: "0123456789abcdef", changes: { since: "fedcba9876543210", files } });
    expect(text).toContain("passed** on commit `0123456`.");
    expect(text).toContain("**Scenarios on this branch:** added `acceptance/scenarios/new.yaml`; ⚠️ changed `acceptance/scenarios/old.yaml`. Their diffs open the Acceptance Report.");
    expect(text).not.toContain("loose");
    expect(walkthrough([], { commit: null, changes: { since: "fedcba9876543210", files: [] } })).toContain("No scenario or starting point changed on this branch.");
    expect(walkthrough([])).toContain("**It can't be told whether scenarios changed on this branch.**");
  });

  it("ends with what all the Acceptance Runs cost together", async () => {
    const [first, second] = [counted(await passing(), { cost: 0.54, seconds: 40, atLeast: false }), counted(await passing(), { cost: 0.3, seconds: 25, atLeast: false })];
    expect(walkthrough([first, second])).toMatch(/\n\n\*\*Cost:\*\* \$0\.84 for 2 Acceptance Runs, 1m 05s in all\.\n$/);
    expect(walkthrough([first, counted(second, { cost: null })])).toContain("**Cost:** at least $0.54 for 2 Acceptance Runs");
  });
});
