import { z } from "zod";
import type { SessionEvent } from "../session";
import type { Tools } from "../throwaway";

export type Verdict = "passed" | "failed";

/** What an expectation is checked against, once the session is over. */
export type Evidence = {
  /** The throwaway server's tools. */
  tools: Tools;
  /** What happened in the session. */
  session: SessionEvent[];
};

/** What checking an expectation came to. */
export type Finding = {
  verdict: Verdict;
  /** What had to be true, exactly. */
  expected: string;
  /** What was. */
  found: string;
  /** Why it failed, in a line or a few. */
  reason?: string;
};

export type Expectation = {
  kind: string;
  /** What must be true, in the words of the scenario. */
  statement: string;
  check(evidence: Evidence): Promise<Finding>;
};

export type Kind = { name: string; schema: z.ZodType<Expectation> };

/**
 * Defines a kind of expectation. A scenario writes one as an entry with the
 * kind's name and the statement, and `fields` beside it to check it by.
 * `problemWith` says what's wrong with fields that don't go together.
 */
export function defineKind<Fields extends z.ZodRawShape>(
  name: string,
  fields: Fields,
  check: (fields: z.infer<z.ZodObject<Fields>>, evidence: Evidence) => Promise<Finding>,
  problemWith: (fields: z.infer<z.ZodObject<Fields>>) => string | undefined = () => undefined,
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
    return { kind: name, statement: String(stated.data[name]), check: (evidence) => check(read.data, evidence) };
  });
  return { name, schema };
}
