import { diff } from "node:util";
import type { ScenarioRun } from "../run";
import { code, verbatim } from "./markdown";
import { jsonWithoutPrivate } from "./private";

/** How many unchanged lines to show around those that changed. */
const AROUND = 2;

const SIGNS = { removed: "-", added: "+" };

/** What the session left different in the Athlete Record: its records, then its documents. */
export function changes({ changes }: ScenarioRun): string {
  return ["### What changed in the Athlete Record", ...parts(changes)].join("\n\n");
}

function parts(changes: ScenarioRun["changes"]): string[] {
  if (changes === null) return ["There was no session, or the Athlete Record couldn't be compared."];
  const { records, documents } = changes;
  if (records.length + documents.length === 0) return ["Nothing changed."];
  const lines = records.map(({ table, change, row }) => `${SIGNS[change]} ${table}: ${inWords(row)}`);
  return [
    ...(lines.length === 0 ? ["No records changed."] : [verbatim(lines.join("\n"), "diff")]),
    ...documents.flatMap(({ path, before, after }) => [
      `${before === null ? "Added" : after === null ? "Removed" : "Changed"}: ${code(path)}`,
      verbatim(documentDiff(before, after), "diff"),
    ]),
  ];
}

const inWords = (row: Record<string, unknown>): string =>
  Object.entries(row).map(([column, value]) => `${column} ${jsonWithoutPrivate(value)}`).join(", ");

function documentDiff(before: string | null, after: string | null): string {
  // The end of the last line only matters if it's what changed.
  const ended = [before, after].every((text) => text === null || text.endsWith("\n"));
  const linesOf = (text: string | null) => (text === null ? [] : (ended ? text.slice(0, -1) : text).split("\n"));
  const lines = diff(linesOf(before), linesOf(after)).map(([operation, line]) => ({ sign: operation === 1 ? "-" : operation === -1 ? "+" : " ", line }));
  const shown = lines.map((_, index) => lines.slice(Math.max(0, index - AROUND), index + AROUND + 1).some(({ sign }) => sign !== " "));
  return lines
    .flatMap(({ sign, line }, index) => {
      if (shown[index]) return [`${sign} ${line}`.trimEnd()];
      return index === 0 || shown[index - 1] ? ["  …"] : [];
    })
    .join("\n");
}
