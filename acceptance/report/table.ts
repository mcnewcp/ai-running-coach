import type { AnyRun, Branch, TitledRun } from ".";
import type { Usage } from "../run";
import { marks } from "../setup";
import { VERDICTS } from "./markdown";

const COLUMNS = ["Scenario", "Verdict", "Cost", "Turns", "Duration"];

/** A row per run, to stop reading at when they all passed. A rerun has a row beside the earlier run's. */
export function table(runs: TitledRun[], { commit }: Branch): string {
  const rows = runs.map(({ title, run }) => {
    const all = marksOf(run);
    return [title, `${VERDICTS[run.verdict]}${all.length > 0 ? ` ⚠️ ${all.join(", ")}` : ""}`, ...took(run.usage)];
  });
  return [
    "## Every Acceptance Run",
    commit
      ? `These are all the Acceptance Runs made on the branch's current commit, \`${commit.slice(0, 7)}\`, one for each time a scenario was played.`
      : "These Acceptance Runs weren't made on a commit.",
    [COLUMNS, COLUMNS.map(() => "---"), ...rows].map((cells) => `| ${cells.map(cell).join(" | ")} |`).join("\n"),
  ].join("\n\n");
}

/** What marks a run as one that can't be taken as it is. Empty for one that can. */
export const marksOf = (run: AnyRun): string[] => ("section" in run ? [...(run.uncommitted ? ["not on the commit alone"] : []), ...run.oddities] : marks(run));

const cell = (text: string): string => text.replace(/\s+/g, " ").replaceAll("|", "\\|");

/** Cost, turns and duration. A dash is for what isn't known. */
const took = (usage: Usage | null): string[] =>
  usage ? [usage.cost === null ? "–" : least(usage, dollars(usage.cost)), least(usage, String(usage.turns)), duration(usage.seconds)] : ["–", "–", "–"];

const least = ({ atLeast }: Usage, amount: string): string => (atLeast ? `at least ${amount}` : amount);

export const dollars = (cost: number): string => (cost > 0 && cost < 0.01 ? "under $0.01" : `$${cost.toFixed(2)}`);

export function duration(seconds: number): string {
  if (seconds < 1) return "under 1s";
  const whole = Math.round(seconds);
  return whole < 60 ? `${whole}s` : `${Math.floor(whole / 60)}m ${String(whole % 60).padStart(2, "0")}s`;
}
