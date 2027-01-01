// The Walkthrough: what the owner reads of the Acceptance Runs made on a
// commit, in place of holding the sessions themselves. It says what had to be
// true and what was found, short enough to read in a few minutes. How it was
// found is in the Acceptance Report, which is for the agents.
import type { Verdict } from "../expectations";
import { type AnyRun, type Branch, UNTOLD } from "../report";
import { code, oneLine, verbatim } from "../report/markdown";
import { withoutPrivate } from "../report/private";
import { dollars, duration, marksOf } from "../report/table";
import type { ScenarioRun } from "../run";

const SIGNS: Record<Verdict, string> = { passed: "✅", failed: "❌", unclear: "❔" };

const NOT_VERIFIED = "➖";

/** Who a quoted line is by. Anything else is from the Athlete Record, which the judge was shown. */
const SPEAKERS: Record<string, string> = { "the coach": "Coach", "the runner": "Runner" };

/** How many characters of a quote, or of what was expected or found, the owner is shown. */
const LENGTH = 400;

/**
 * What the Walkthrough says of one run: each expectation with its verdict.
 * One that passed by a judge has the line the judge went by, and one that
 * didn't pass has what was expected and found.
 */
export function criteria({ scenario, findings, problem }: ScenarioRun): string {
  const checked = findings.map(({ expectation: { statement }, finding: { verdict, expected, found, reason, quote } }) => {
    const line = `- ${SIGNS[verdict]} ${oneLine(statement)}`;
    if (verdict === "passed") return quote ? `${line}\n  > **${SPEAKERS[quote.from] ?? "In the record"}:** ${oneLine(shortened(quote.text))}` : line;
    const same = oneLine(expected) === oneLine(statement);
    return [line, ...(reason ? [`Why: ${oneLine(shortened(reason))}`] : []), ...(same ? [] : ["Expected:", verbatim(shortened(expected))]), "Found:", verbatim(shortened(found))]
      .map((part, index) => (index === 0 ? part : indented(part)))
      .join("\n\n");
  });
  const unchecked = scenario.expectations.slice(findings.length).map(({ statement }) => `- ${NOT_VERIFIED} Not checked: ${oneLine(statement)}`);
  const all = [...checked, ...unchecked];
  // A list in which one entry has paragraphs is spaced out all through.
  const spaced = all.some((entry) => entry.includes("\n\n"));
  return [...(problem === null ? [] : [`**The scenario wasn't played to its end.** ${oneLine(problem)}`]), ...(all.length > 0 ? [all.join(spaced ? "\n\n" : "\n")] : [])].join("\n\n");
}

/** Cut to what the owner is shown. What's private goes first: half an email address at the cut wouldn't be known for one. */
function shortened(text: string): string {
  const left = withoutPrivate(text);
  return left.length > LENGTH ? `${left.slice(0, LENGTH).trimEnd()}…\n(The rest is in the Acceptance Report.)` : left;
}

const indented = (text: string): string => text.split("\n").map((line) => (line === "" ? "" : `  ${line}`)).join("\n");

/** A scenario with every Acceptance Run of it made on the commit, numbered in the order they were made. */
type Played = {
  name: string;
  runs: { run: AnyRun; number: number; marks: string[] }[];
  /** By the runs that count, which are those that nothing marks. Null if none does: then it isn't verified. */
  verdict: Verdict | null;
};

/** All of `runs`, which are in the order they were made. */
export function walkthrough(runs: AnyRun[], branch: Branch = UNTOLD): string {
  const scenarios = [...Map.groupBy(runs, ({ scenario }) => scenario.id).values()].map((same): Played => {
    const numbered = same.map((run, index) => ({ run, number: index + 1, marks: marksOf(run) }));
    const verdicts = numbered.filter(({ marks }) => marks.length === 0).map(({ run }) => run.verdict);
    return {
      name: oneLine(same[0]!.scenario.name),
      runs: numbered,
      verdict: verdicts.length === 0 ? null : ((["failed", "unclear"] as const).find((verdict) => verdicts.includes(verdict)) ?? "passed"),
    };
  });
  return withoutPrivate(
    `${["# Walkthrough", result(scenarios, branch), changed(branch), "## What had to be true, and what was found", ...scenarios.map(found), cost(runs)].filter(Boolean).join("\n\n")}\n`,
  );
}

/** How many scenarios passed, to stop reading at when they all did. */
function result(scenarios: Played[], { commit }: Branch): string {
  const where = commit ? ` on commit \`${commit.slice(0, 7)}\`` : ", and not on a commit";
  if (scenarios.length === 0) return `**No Acceptance Scenario was played**${where}.`;
  const others = scenarios.filter(({ verdict }) => verdict !== "passed");
  const count = others.length === 0 && scenarios.length > 1 ? `All ${scenarios.length}` : `${scenarios.length - others.length} of ${scenarios.length}`;
  const uncounted = scenarios.flatMap(({ runs }) => runs).filter(({ marks }) => marks.length > 0).length;
  return [
    `**${count} Acceptance ${scenarios.length === 1 ? "Scenario" : "Scenarios"} passed**${where}.`,
    ...(others.length === 0 ? [] : [`Not passed: ${others.map(({ name, verdict }) => `${name} (${verdict ?? "not verified"})`).join(", ")}.`]),
    ...(uncounted === 0 ? [] : [`⚠️ ${uncounted === 1 ? "1 Acceptance Run doesn't" : `${uncounted} Acceptance Runs don't`} count, as marked below.`]),
  ].join(" ");
}

/** Which scenario files the branch changed, without their diffs: the Acceptance Report has those. */
function changed({ changes }: Branch): string {
  if ("unknown" in changes) return `**It can't be told whether scenarios changed on this branch.** The reason is that ${changes.unknown}.`;
  if (changes.files.length === 0) return "No scenario or starting point changed on this branch.";
  const kinds = [
    ["Added", "added"],
    ["Changed", "⚠️ changed"],
    ["Removed", "⚠️ removed"],
  ] as const;
  const listed = kinds.flatMap(([change, word]) => {
    const paths = changes.files.filter((file) => file.change === change).map(({ path }) => code(path));
    return paths.length === 0 ? [] : [`${word} ${paths.join(", ")}`];
  });
  return `**Scenarios on this branch:** ${listed.join("; ")}. Their diffs open the Acceptance Report.`;
}

/** One scenario: its verdict, then what was found in the run that shows it best. */
function found({ name, runs, verdict }: Played): string {
  const counted = runs.filter(({ marks }) => marks.length === 0);
  const passed = counted.filter(({ run }) => run.verdict === "passed");
  const tally = verdict === null ? " (not verified)" : counted.length > 1 ? ` (passed ${passed.length} of ${counted.length} Acceptance Runs)` : "";
  // If it passed, the last run stands for them all. If not, each run that didn't pass is there. If none counts, the last one is.
  const shown = verdict === null ? runs.slice(-1) : verdict === "passed" ? counted.slice(-1) : counted.filter(({ run }) => run.verdict !== "passed");
  const uncounted = runs
    .filter(({ marks }) => marks.length > 0)
    .map(({ run, number, marks }) => `⚠️ Not counted: ${runs.length > 1 ? `Acceptance Run ${number} of ${runs.length}` : "its Acceptance Run"}, which ${run.verdict === "unclear" ? "is unclear" : run.verdict} (${marks.join(", ")}).`);
  return [
    `### ${verdict === null ? NOT_VERIFIED : SIGNS[verdict]} ${name}${tally}`,
    ...(uncounted.length === 0 ? [] : [uncounted.join("\n")]),
    ...shown.flatMap(({ run, number }) => [
      ...(runs.length > 1 && (shown.length > 1 || verdict !== "passed") ? [`**Acceptance Run ${number} of ${runs.length}:**`] : []),
      "section" in run ? run.criteria : criteria(run),
    ]),
  ].join("\n\n");
}

/** What all the runs took together. */
function cost(runs: AnyRun[]): string {
  if (runs.length === 0) return "";
  const usages = runs.flatMap(({ usage }) => (usage ? [usage] : []));
  const costs = usages.flatMap(({ cost }) => (cost === null ? [] : [cost]));
  const atLeast = usages.length < runs.length || costs.length < usages.length || usages.some(({ atLeast }) => atLeast);
  const spent = costs.length === 0 ? "an unknown amount" : `${atLeast ? "at least " : ""}${dollars(costs.reduce((sum, cost) => sum + cost, 0))}`;
  const seconds = usages.reduce((sum, usage) => sum + usage.seconds, 0);
  return `**Cost:** ${spent} for ${runs.length === 1 ? "1 Acceptance Run" : `${runs.length} Acceptance Runs`}, ${duration(seconds)} in all.`;
}
