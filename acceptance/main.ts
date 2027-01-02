// The acceptance command: plays Acceptance Scenarios and writes the
// Acceptance Report and the Walkthrough (README, "Acceptance Runs").
//
//   npm run acceptance -- [<scenario>…] --coach <program> --runner <program> [--judge <program>] [<option>…]
import { closeSync, existsSync, mkdirSync, openSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { scenarioChanges } from "./changes";
import { configuredStores, refuseConfigured } from "./configured";
import { keptRuns } from "./kept";
import { LIMITS } from "./limits";
import { acceptanceRun, type BrokenOffBy, requireJudge, type ScenarioRun } from "./run";
import { readScenarios } from "./scenario";
import { report } from "./report";
import { summary } from "./report/summary";
import { walkthrough } from "./walkthrough";

const CHECKOUT = resolve(import.meta.dirname, "..");
/** Gitignored: an Acceptance Report isn't part of the repo. */
const REPORT = join(CHECKOUT, ".scratch/acceptance/report.md");
/** The Walkthrough's name. It's written beside the Acceptance Report. */
const WALKTHROUGH = "walkthrough.md";

const USAGE = `Usage: npm run acceptance -- [<scenario>…] --coach <program> --runner <program> [--judge <program>] [<option>…]

  <scenario>             the name of a file in acceptance/scenarios/, without .yaml. All of them if none is given
  --coach <program>      the program that plays the coach
  --runner <program>     the program that plays the runner
  --judge <program>      the program that decides what code can't. Needed if a scenario has a "conversation" or "judged"
                         expectation, or one with "before the runner"
  --report <file>        where to write the Acceptance Report, if not to .scratch/acceptance/report.md.
                         The Walkthrough is written beside it, as ${WALKTHROUGH}
  --coach-model <model>  the model for the coach. If not given, the coach program's own choice
  --runner-model <model> the same for the runner
  --judge-model <model>  the same for the judge

A scenario that reaches one of these limits ends there, and fails:

  --max-turns <n>        the coach's turns, as Claude Code counts them (${LIMITS.turns})
  --max-minutes <n>      how long it lasts (${LIMITS.minutes})
  --max-dollars <n>      what the coach, the runner and the judge cost together (${LIMITS.dollars})

acceptance/claude/ has the three programs that use Claude: coach, runner and judge. They cost money.`;

// Exiting removes the stores and stops the coach. Not `once`: a second signal
// would then end the process in the middle of that.
const signals = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 };
/** Why the process ends in the middle of a scenario, if it does. An error that comes first isn't hidden by a signal. */
let brokenOffBy: BrokenOffBy | undefined;
for (const [signal, code] of Object.entries(signals)) {
  process.on(signal, () => {
    brokenOffBy ??= "a signal";
    process.exit(code);
  });
}
// One that nothing catches, which ends the process.
process.on("uncaughtExceptionMonitor", (error) => (brokenOffBy ??= error));

const options = readOptions();
if (options === "help") {
  console.log(USAGE);
} else {
  try {
    const { scenarios: ids, file, ...players } = options;
    const short = join(dirname(file), WALKTHROUGH);
    const configured = configuredStores(process.env, CHECKOUT);
    // All that refuses a run comes before anything is kept.
    refuseConfigured(tmpdir(), configured);
    // Before the scenarios are read, so that it knows whether they were as committed.
    const kept = keptRuns(CHECKOUT);
    const scenarios = readScenarios(ids);
    requireJudge(scenarios, players.judge);
    requireWritable("Acceptance Report", file);
    requireWritable("Walkthrough", short);
    const branch = { commit: kept.commit, changes: scenarioChanges(CHECKOUT) };
    let keep = (_: ScenarioRun) => {};
    const begun = (soFar: (by: BrokenOffBy) => ScenarioRun) => {
      const finish = kept.begin(soFar("a signal"));
      // Also when the run is broken off, so that the Acceptance Report is never an earlier one that doesn't show it.
      const breakOff = () => {
        try {
          keep(soFar(brokenOffBy ?? new Error("it ended before the scenario did, and nothing says why")));
        } catch (error) {
          // Whatever else is to be done on exit, stopping the coach for one, comes after this.
          console.error(`The Acceptance Report and the Walkthrough couldn't be written: ${(error as Error).message}`);
        }
      };
      process.once("exit", breakOff);
      keep = (run) => {
        process.off("exit", breakOff);
        finish(run);
        mkdirSync(dirname(file), { recursive: true });
        const all = kept.all();
        // Also with the runs themselves, where they outlast this checkout if it's a worktree that gets removed.
        for (const at of [file, join(kept.folder, basename(REPORT))]) writeFileSync(at, report(all, branch));
        for (const at of [short, join(kept.folder, WALKTHROUGH)]) writeFileSync(at, walkthrough(all, branch));
      };
    };

    const runs: ScenarioRun[] = [];
    for (const scenario of scenarios) {
      const [run] = await acceptanceRun([scenario], { ...players, configured, temporary: tmpdir(), begun });
      runs.push(run!);
      keep(run!);
    }
    console.log(`${summary(runs)}\n\nThe Acceptance Report is in ${file}\nThe Walkthrough is in ${short}\nBoth are kept in ${kept.folder} too`);
    process.exitCode = runs.every(({ verdict }) => verdict === "passed") ? 0 : 1;
  } catch (error) {
    brokenOffBy ??= error as Error;
    console.error((error as Error).message);
    process.exitCode = 1;
  }
}

/** Fails if `what` can't be written to `file`, before anything is paid for. */
function requireWritable(what: string, file: string): void {
  try {
    mkdirSync(dirname(file), { recursive: true });
    const there = existsSync(file);
    closeSync(openSync(file, "a"));
    if (!there) rmSync(file);
  } catch (error) {
    throw new Error(`The ${what} can't be written to ${file}: ${(error as Error).message}`);
  }
}

/** The command line's options, or a usage message and exit code 2 if they're wrong. */
function readOptions() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        coach: { type: "string" },
        runner: { type: "string" },
        judge: { type: "string" },
        report: { type: "string" },
        "coach-model": { type: "string" },
        "runner-model": { type: "string" },
        "judge-model": { type: "string" },
        "max-turns": { type: "string", default: String(LIMITS.turns) },
        "max-minutes": { type: "string", default: String(LIMITS.minutes) },
        "max-dollars": { type: "string", default: String(LIMITS.dollars) },
        help: { type: "boolean" },
      },
    });
    if (values.help) return "help";
    const { coach, runner, judge } = values;
    if (!coach || !runner) throw new Error("Give both --coach and --runner.");
    if (values.report && basename(values.report) === WALKTHROUGH) throw new Error(`--report can't be named ${WALKTHROUGH}, which is the Walkthrough beside it.`);
    const limit = (name: "max-turns" | "max-minutes" | "max-dollars") => {
      const value = Number(values[name]);
      if (!(value > 0)) throw new Error(`--${name} has to be a number above 0, not "${values[name]}".`);
      return value;
    };
    return {
      scenarios: positionals,
      // The programs run in folders of their own.
      coach: resolve(coach),
      runner: resolve(runner),
      judge: judge ? resolve(judge) : undefined,
      coachModel: values["coach-model"],
      runnerModel: values["runner-model"],
      judgeModel: values["judge-model"],
      limits: { turns: limit("max-turns"), minutes: limit("max-minutes"), dollars: limit("max-dollars") },
      file: resolve(values.report ?? REPORT),
    };
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${USAGE}`);
    process.exit(2);
  }
}
