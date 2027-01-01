import { z } from "zod";
import type { Judgement, Question } from "../judge";
import type { SessionEvent } from "../session";
import type { Tools } from "../throwaway";
import type { ToolCall } from "../tool-call";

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
  /** The line that a judge's verdict stands on, and whose it is: "the coach", "the runner" or "what it was shown". */
  quote?: { text: string; from: string };
  /** Whether code decided it alone after all, though the expectation is one that can need the judge. */
  judgeNotAsked?: boolean;
};

/** A tool call that an expectation names. */
export type NamedCall = {
  call: ToolCall;
  /** Whether checking the expectation makes this very call. If not, the call is one the coach may make, with these arguments among others. */
  made: boolean;
  /** Whether it mustn't be made, so that one which can never be passes unseen. */
  unwanted?: boolean;
  /** Whether it has to be of a tool that only reads. */
  onlyReads?: boolean;
  /** What its output must have, if the expectation says so. */
  output?: Record<string, unknown>;
};

/** What an expectation names that the server or the Athlete Record must know, or the expectation means nothing. */
export type Names = {
  calls: NamedCall[];
  /** Documents' paths. */
  documents: string[];
};

export type Expectation = {
  kind: string;
  /** What must be true, in the words of the scenario. */
  statement: string;
  /** Whether a judge decides it, and not code. In part, if the judge only finds the place that code goes by. */
  judged: boolean | "in part";
  /** The tools and documents it names, for checking a scenario without playing it (../check.ts). */
  names: Names;
  check(evidence: Evidence): Promise<Finding>;
};

export type Kind = { name: string; schema: z.ZodType<Expectation> };

/**
 * Defines a kind of expectation. A scenario writes one as an entry with the
 * kind's name and the statement, and `fields` beside it to check it by.
 * `names` says which tools and documents the fields name. Every kind has to
 * give it, because a name nobody checks can be misspelt and pass.
 * `problemWith` says what's wrong with fields that don't go together.
 * `judged` is for a kind that asks the judge, or does with some fields.
 */
export function defineKind<Fields extends z.ZodRawShape>(
  name: string,
  fields: Fields,
  check: (fields: z.infer<z.ZodObject<Fields>>, evidence: Evidence, statement: string) => Promise<Finding>,
  {
    names,
    judged = () => false,
    problemWith = () => undefined,
  }: {
    names: (fields: z.infer<z.ZodObject<Fields>>) => Partial<Names>;
    judged?: (fields: z.infer<z.ZodObject<Fields>>) => Expectation["judged"];
    problemWith?: (fields: z.infer<z.ZodObject<Fields>>) => string | undefined;
  },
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
    return {
      kind: name,
      statement: words,
      judged: judged(read.data),
      names: { calls: [], documents: [], ...names(read.data) },
      check: (evidence) => check(read.data, evidence, words),
    };
  });
  return { name, schema };
}
