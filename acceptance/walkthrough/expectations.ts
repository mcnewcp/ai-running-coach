import type { ScenarioRun } from "../run";
import { verbatim, VERDICTS } from "./markdown";

/** Each expectation with its verdict and the evidence for it. */
export function expectations({ scenario, findings }: ScenarioRun): string {
  const checked = findings.map(({ expectation: { kind, statement }, finding: { verdict, expected, found, reason } }) =>
    [
      `#### ${VERDICTS[verdict]} (${kind}): ${statement}`,
      ...(reason ? ["Why:", verbatim(reason)] : []),
      "Expected:",
      verbatim(expected),
      "Found:",
      verbatim(found),
    ].join("\n\n"),
  );
  const unchecked = scenario.expectations.slice(findings.length).map(({ kind, statement }) => `#### Not checked (${kind}): ${statement}`);
  return ["### Expectations", ...checked, ...unchecked].join("\n\n");
}
