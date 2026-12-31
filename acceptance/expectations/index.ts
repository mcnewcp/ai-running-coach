// The kinds of expectation a scenario can have. Each is a module of its own:
// to add one, define it with `defineKind` and list it here.
import { z } from "zod";
import { conduct } from "./conduct";
import { conversation } from "./conversation";
import { document } from "./document";
import { judged } from "./judged";
import type { Expectation, Kind } from "./kind";
import { record } from "./record";

export type { Evidence, Expectation, Finding, NamedCall, Names, Verdict } from "./kind";

const KINDS: Kind[] = [
  record,
  document,
  conduct,
  conversation,
  judged,
];

/** One entry of a scenario's expectations, of the kind it names. */
export const expectationSchema = z.record(z.string(), z.unknown()).transform((entry, context): Expectation => {
  const kinds = KINDS.filter(({ name }) => name in entry);
  if (kinds.length !== 1) {
    context.addIssue(`an expectation is one of these kinds: ${KINDS.map(({ name }) => name).join(", ")}`);
    return z.NEVER;
  }
  const read = kinds[0]!.schema.safeParse(entry);
  if (read.success) return read.data;
  for (const { message, path } of read.error.issues) context.addIssue({ code: "custom", message, path });
  return z.NEVER;
});
