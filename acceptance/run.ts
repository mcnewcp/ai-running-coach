// An Acceptance Run: each scenario played out once, against a server of its
// own, and what came of it.
import { failingBackup } from "./backup";
import type { ConfiguredStores } from "./configured";
import { buildStartingRecord } from "./starting-record";
import type { Evidence, Expectation, Finding, Verdict } from "./expectations";
import { judgementOf } from "./judge";
import type { Scenario } from "./scenario";
import { holdSession, type Players, type SessionEvent } from "./session";
import { type Changes, changesBetween, type Snapshot, takeSnapshot } from "./snapshot";
import { connectTo, startThrowaway } from "./throwaway";

export type ScenarioRun = {
  scenario: Scenario;
  session: SessionEvent[];
  /** What kept the scenario from being played to its end, or null. */
  problem: string | null;
  /** What's different in the Athlete Record between the start of the session and its end. Null if the session never began, or it couldn't be read. */
  changes: Changes | null;
  /** Each expectation with what was found. Empty if there was nothing to check, because the session never began. */
  findings: { expectation: Expectation; finding: Finding }[];
  verdict: Verdict;
};

export type RunOptions = Players & {
  /** The program that decides Conversation expectations. Only needed if a scenario has one. */
  judge?: string;
  /** The folder to make the throwaway stores in. */
  temporary: string;
  /** The stores to stay out of. */
  configured: ConfiguredStores[];
};

export async function acceptanceRun(scenarios: Scenario[], options: RunOptions): Promise<ScenarioRun[]> {
  const judged = scenarios.filter(({ expectations }) => expectations.some(({ judged }) => judged));
  if (judged.length > 0 && !options.judge) {
    throw new Error(`Give --judge, the program that decides Conversation expectations. These scenarios have some: ${judged.map(({ id }) => id).join(", ")}.`);
  }
  const runs: ScenarioRun[] = [];
  for (const scenario of scenarios) runs.push(await runScenario(scenario, options));
  return runs;
}

async function runScenario(scenario: Scenario, { temporary, configured, judge, ...players }: RunOptions): Promise<ScenarioRun> {
  const now = scenario.moment.instant;
  const backup = scenario.lastGoodBackup === null ? null : failingBackup(scenario.lastGoodBackup, now);
  const server = await startThrowaway({ clock: () => now, temporary, configured, backup });
  try {
    const tools = await connectTo(server);
    const session: SessionEvent[] = [];
    const findings: ScenarioRun["findings"] = [];
    let problem: string | null = null;
    let before: Snapshot | null = null;
    let changes: Changes | null = null;
    try {
      await buildStartingRecord(scenario, tools);
      before = await takeSnapshot(tools);
      await server.obsidian.editDuring(scenario.edits, () => holdSession(scenario.brief, players, server, session));
    } catch (error) {
      problem = (error as Error).message;
    }
    // Before the expectations are checked: what their calls change isn't the coach's doing.
    if (before && session.length > 0) {
      try {
        changes = changesBetween(before, await takeSnapshot(tools));
      } catch (error) {
        problem ??= (error as Error).message;
      }
    }
    // Also after a session that broke off: what it left helps to see why.
    if (session.length > 0) {
      const folder = server.folder("judge");
      const evidence: Evidence = { tools, session, judge: (question) => judgementOf(judge!, folder, question) };
      for (const expectation of scenario.expectations) {
        findings.push({ expectation, finding: await expectation.check(evidence) });
      }
    }
    await tools.close();
    return { scenario, session, problem, changes, findings, verdict: problem === null ? overall(findings) : "failed" };
  } finally {
    await server.close();
  }
}

/** A scenario passes only if all its expectations did. One that failed outweighs one that's unclear. */
function overall(findings: ScenarioRun["findings"]): Verdict {
  const verdicts = findings.map(({ finding }) => finding.verdict);
  return (["failed", "unclear"] as const).find((verdict) => verdicts.includes(verdict)) ?? "passed";
}
