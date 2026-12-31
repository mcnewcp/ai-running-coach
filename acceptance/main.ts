// The acceptance command: plays Acceptance Scenarios and writes the
// Walkthrough (README, "Acceptance Runs").
//
//   npm run acceptance -- [<scenario>…] --coach <program> --runner <program> [--judge <program>] [--walkthrough <file>]
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { scenarioChanges } from "./changes";
import { configuredStores, refuseConfigured } from "./configured";
import { keptRuns } from "./kept";
import { acceptanceRun, requireJudge, type ScenarioRun } from "./run";
import { readScenarios } from "./scenario";
import { walkthrough } from "./walkthrough";
import { summary } from "./walkthrough/summary";

const CHECKOUT = resolve(import.meta.dirname, "..");
/** Gitignored: a Walkthrough isn't part of the repo. */
const WALKTHROUGH = join(CHECKOUT, ".scratch/acceptance/walkthrough.md");

const USAGE = `Usage: npm run acceptance -- [<scenario>…] --coach <program> --runner <program> [--judge <program>] [--walkthrough <file>]

  <scenario>             the name of a file in acceptance/scenarios/, without .yaml. All of them if none is given
  --coach <program>      the program that plays the coach
  --runner <program>     the program that plays the runner
  --judge <program>      the program that decides Conversation expectations. Needed if a scenario has any
  --walkthrough <file>   where to write the Walkthrough, if not to .scratch/acceptance/walkthrough.md`;

// Exiting removes the stores and stops the coach.
process.once("SIGINT", () => process.exit(130));
process.once("SIGTERM", () => process.exit(143));

const options = readOptions();
if (options === "help") {
  console.log(USAGE);
} else {
  try {
    const { scenarios: ids, file, ...players } = options;
    const configured = configuredStores(process.env, CHECKOUT);
    // All that refuses a run comes before anything is kept.
    refuseConfigured(tmpdir(), configured);
    const scenarios = readScenarios(ids);
    requireJudge(scenarios, players.judge);
    const kept = keptRuns(CHECKOUT);
    const branch = { commit: kept.commit, changes: scenarioChanges(CHECKOUT) };
    let keep = (_: ScenarioRun) => {};
    const begun = (soFar: () => ScenarioRun) => {
      const finish = kept.begin(soFar());
      // Also when the run is cut off, so that the Walkthrough is never an earlier one that doesn't show it.
      const cutOff = () => keep(soFar());
      process.once("exit", cutOff);
      keep = (run) => {
        process.off("exit", cutOff);
        finish(run);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, walkthrough(kept.all(), branch));
      };
    };

    const runs: ScenarioRun[] = [];
    for (const scenario of scenarios) {
      const [run] = await acceptanceRun([scenario], { ...players, configured, temporary: tmpdir(), begun });
      runs.push(run!);
      keep(run!);
    }
    console.log(`${summary(runs)}\n\nThe Walkthrough is in ${file}`);
    process.exitCode = runs.every(({ verdict }) => verdict === "passed") ? 0 : 1;
  } catch (error) {
    console.error((error as Error).message);
    process.exitCode = 1;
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
        walkthrough: { type: "string" },
        help: { type: "boolean" },
      },
    });
    if (values.help) return "help";
    const { coach, runner, judge } = values;
    if (!coach || !runner) throw new Error("Give both --coach and --runner.");
    // The programs run in folders of their own.
    return {
      scenarios: positionals,
      coach: resolve(coach),
      runner: resolve(runner),
      judge: judge ? resolve(judge) : undefined,
      file: resolve(values.walkthrough ?? WALKTHROUGH),
    };
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${USAGE}`);
    process.exit(2);
  }
}
