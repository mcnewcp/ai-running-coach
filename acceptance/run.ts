// Plays Acceptance Scenarios. Each one played is an Acceptance Run, against a
// server of its own, and this is what comes of it.
import type { ConfiguredStores } from "./configured";
import { buildStartingRecord, startFor } from "./starting-record";
import type { Evidence, Expectation, Finding, Verdict } from "./expectations";
import { judgementOf } from "./judge";
import { LimitReached, type Limits, LIMITS, Meter, type Usage } from "./limits";
import type { Scenario } from "./scenario";
import { played, type Setup } from "./setup";
import { holdSession, type Players, type SessionEvent } from "./session";
import { type Changes, changesBetween, type Snapshot, takeSnapshot } from "./snapshot";
import { connectTo } from "./throwaway";

export type { Usage } from "./limits";

export type ScenarioRun = {
  scenario: Scenario;
  setup: Setup;
  /** That something other than the session or a limit ended it before its end, if so: the mark that the table has for it. */
  ended?: string;
  session: SessionEvent[];
  /** What kept the scenario from being played to its end, or null. A limit it reached, for one. */
  problem: string | null;
  /** What's different in the Athlete Record between the start of the session and its end. Null if the session never began, or it couldn't be read. */
  changes: Changes | null;
  /** Each expectation with what was found. Empty if there was nothing to check, because the session never began. */
  findings: { expectation: Expectation; finding: Finding }[];
  verdict: Verdict;
  usage: Usage;
};

/** What ended an Acceptance Run in the middle: a signal, or an error of the command's own, such as for want of a folder to work in. */
export type BrokenOffBy = "a signal" | Error;

export type RunOptions = Players & {
  /** The program that decides what code can't. Only needed if a scenario has an expectation of that sort. */
  judge?: string;
  /** The model it's to use, if not its own choice. */
  judgeModel?: string;
  /** The folder to make the throwaway stores in. */
  temporary: string;
  /** The stores to stay out of. */
  configured: ConfiguredStores[];
  /** For each scenario. */
  limits?: Limits;
  /** Called as each scenario begins, with a function that gives its run as far as it has got, for if it's broken off. */
  begun?: (soFar: (by: BrokenOffBy) => ScenarioRun) => void;
};

/** Fails if a scenario needs a judge and there's none. */
export function requireJudge(scenarios: Scenario[], judge: string | undefined): void {
  const judged = scenarios.filter(({ expectations }) => expectations.some(({ judged }) => judged));
  if (judged.length > 0 && !judge) {
    throw new Error(`Give --judge, the program that decides what code can't. These scenarios need it: ${judged.map(({ id }) => id).join(", ")}.`);
  }
}

export async function acceptanceRun(scenarios: Scenario[], options: RunOptions): Promise<ScenarioRun[]> {
  requireJudge(scenarios, options.judge);
  const runs: ScenarioRun[] = [];
  for (const scenario of scenarios) runs.push(await runScenario(scenario, options));
  return runs;
}

async function runScenario(scenario: Scenario, { temporary, configured, judge, judgeModel, limits = LIMITS, begun, ...players }: RunOptions): Promise<ScenarioRun> {
  const meter = new Meter(limits);
  const setup: Setup = {
    players: {
      coach: played("coach", players.coach, players.coachModel),
      runner: played("runner", players.runner, players.runnerModel),
      ...(judge && scenario.expectations.some(({ judged }) => judged) && { judge: played("judge", judge, judgeModel) }),
    },
    limits,
  };
  const session: SessionEvent[] = [];
  const findings: ScenarioRun["findings"] = [];
  let changes: Changes | null = null;
  let problem: string | null = null;
  const outcome = (): ScenarioRun => {
    return { scenario, setup, session, problem, changes, findings, verdict: problem === null ? overall(findings) : "failed", usage: meter.usage };
  };
  begun?.((by) => {
    const [ended, what] = by === "a signal" ? ["cut off", "the Acceptance Run was cut off."] : ["the command failed", `the command failed: ${by.message}`];
    // What went wrong before that counts for more than that it was broken off.
    const earlier = problem ?? meter.reached?.message;
    const all = earlier === undefined ? `${what[0]!.toUpperCase()}${what.slice(1)}` : `${earlier} After that, ${what}`;
    const lost = session.length > 0 && earlier === undefined ? " If the coach was in the middle of a turn, what it did in that turn isn't here." : "";
    return { ...outcome(), verdict: "failed", problem: `${all}${lost}`, ended, usage: meter.usageSoFar };
  });

  const server = await startFor(scenario, { temporary, configured });
  try {
    const tools = await connectTo(server);
    let before: Snapshot | null = null;
    try {
      await buildStartingRecord(scenario, tools);
      before = await takeSnapshot(tools);
      await server.obsidian.editDuring(scenario.edits, () => holdSession(scenario.brief, players, server, meter, session));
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
      const evidence: Evidence = {
        tools,
        session,
        judge: async (question) => {
          try {
            meter.check();
            return await judgementOf({ player: "judge", program: judge!, folder, model: judgeModel }, question, meter);
          } catch (error) {
            if (!(error instanceof LimitReached)) throw error;
            problem ??= error.message;
            throw new Error("couldn't answer within the scenario's limits");
          }
        },
      };
      for (const expectation of scenario.expectations) {
        findings.push({ expectation, finding: await expectation.check(evidence) });
      }
    }
    await tools.close();
    return outcome();
  } finally {
    await server.close();
  }
}

/** A scenario passes only if all its expectations did. One that failed outweighs one that's unclear. */
function overall(findings: ScenarioRun["findings"]): Verdict {
  const verdicts = findings.map(({ finding }) => finding.verdict);
  return (["failed", "unclear"] as const).find((verdict) => verdicts.includes(verdict)) ?? "passed";
}
