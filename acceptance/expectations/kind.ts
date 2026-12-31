import { z } from "zod";
import type { Judgement, Question } from "../judge";
import type { SessionEvent } from "../session";
import type { Tools } from "../throwaway";

export type Verdict = "passed" | "failed" | "unclear";

/** What an expectation is checked against, once the session is over. */
export type Evidence = {
  /** The throwaway server's tools. */
  tools: Tools;
  /** What happened in the session. */
  session: SessionEvent[];
  /** Asks the judge. Fails if it gives no answer. */
  judge(question: Question): Promise<Judgement>;
};

/** What checking an expectation came to. */
export type Finding = {
  verdict: Verdict;
  /** What had to be true, exactly. */
  expected: string;
  /** What was. */
  found: string;
  /** Why it failed or is unclear, in a line or a few. If a judge decided, also why it passed. */
  reason?: string;
};

export type Expectation = {
  kind: string;
  /** What must be true, in the words of the scenario. */
  statement: string;
  /** Whether a judge decides it, and not code. */
  judged: boolean;
  check(evidence: Evidence): Promise<Finding>;
};

export type Kind = { name: string; schema: z.ZodType<Expectation> };

/**
 * Defines a kind of expectation. A scenario writes one as an entry with the
 * kind's name and the statement, and `fields` beside it to check it by.
 * `problemWith` says what's wrong with fields that don't go together.
 * `judged` is for a kind that asks the judge.
 */
export function defineKind<Fields extends z.ZodRawShape>(
  name: string,
  fields: Fields,
  check: (fields: z.infer<z.ZodObject<Fields>>, evidence: Evidence, statement: string) => Promise<Finding>,
  {
    judged = false,
    problemWith = () => undefined,
  }: { judged?: boolean; problemWith?: (fields: z.infer<z.ZodObject<Fields>>) => string | undefined } = {},
): Kind {
  const statement = z.strictObject({ [name]: z.string().trim().min(1) });
  const own = z.strictObject(fields);
  const schema = z.record(z.string(), z.unknown()).transform((entry, context): Expectation => {
    const { [name]: said, ...rest } = entry;
    const stated = statement.safeParse({ [name]: said });
    const read = own.safeParse(rest);
    for (const issue of [...(stated.error?.issues ?? []), ...(read.error?.issues ?? [])]) {
      context.addIssue({ code: "custom", message: issue.message, path: issue.path });
    }
    if (!stated.success || !read.success) return z.NEVER;
    const problem = problemWith(read.data);
    if (problem !== undefined) {
      context.addIssue(problem);
      return z.NEVER;
    }
    const words = String(stated.data[name]);
    return { kind: name, statement: words, judged, check: (evidence) => check(read.data, evidence, words) };
  });
  return { name, schema };
}
