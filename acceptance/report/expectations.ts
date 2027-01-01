import type { ScenarioRun } from "../run";
import type { Expectation } from "../expectations";
import { oneLine, verbatim, VERDICTS } from "./markdown";

/** Each expectation with its verdict and the evidence for it. */
export function expectations({ scenario, findings }: ScenarioRun): string {
  const checked = findings.map(({ expectation, finding: { verdict, expected, found, reason, judgeNotAsked } }) =>
    [
      `#### ${VERDICTS[verdict]} ${stated(expectation, judgeNotAsked)}`,
      ...(reason ? ["Why:", verbatim(reason)] : []),
      "Expected:",
      verbatim(expected),
      "Found:",
      verbatim(found),
    ].join("\n\n"),
  );
  const unchecked = scenario.expectations.slice(findings.length).map((expectation) => `#### Not checked ${stated(expectation)}`);
  return ["### Expectations", ...checked, ...unchecked].join("\n\n");
}

/** What must be true, after its kind and whether a judge decides that, or did. */
function stated({ kind, statement, judged }: Expectation, judgeNotAsked = false): string {
  const by = judgeNotAsked ? ", decided by code alone: the judge wasn't asked" : judged === "in part" ? ", judged in part" : judged ? ", judged" : "";
  return `(${kind}${by.replace(`, ${kind}`, "")}): ${oneLine(statement)}`;
}
