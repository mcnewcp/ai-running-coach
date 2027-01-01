import type { Branch, TitledRun } from ".";
import { code, verbatim } from "./markdown";

/** The scenario files the branch changed, with their diffs: an approved scenario is only worth something if it's the one that was run. */
export function changedScenarios(_: TitledRun[], { changes }: Branch): string {
  return ["## Scenarios changed on this branch", ...said(changes)].join("\n\n");
}

function said(changes: Branch["changes"]): string[] {
  if ("unknown" in changes) return [`**It can't be told whether scenarios changed.** The reason is that ${changes.unknown}.`];
  const { since, files } = changes;
  const left = `where the branch left \`main\` (\`${since.slice(0, 7)}\`)`;
  if (files.length === 0) return [`None: every scenario and starting point is as it was ${left}.`];
  return [
    `These scenarios and starting points aren't as they were ${left}.`,
    ...files.flatMap(({ change, path, diff }) => [`### ${change}: ${code(path)}`, verbatim(diff, "diff")]),
  ];
}
