import { z } from "zod";
import { checkPath } from "../../src/core/documents";
import { documentPaths, documentText } from "../reading";
import { defineKind } from "./kind";

/** A document's path. One that can't be a document's would never be there, whatever the coach did. */
const path = z.string().superRefine((path, context) => {
  try {
    checkPath(path);
  } catch (error) {
    context.addIssue((error as Error).message);
  }
});

/** A Document expectation: a document exists, or doesn't, or contains some text. */
export const document = defineKind(
  "document",
  { path, exists: z.boolean().optional(), contains: z.string().trim().min(1).optional() },
  async ({ path, exists, contains }, { tools }) => {
    const there = await documentPaths(tools);
    const text = there.includes(path) ? await documentText(tools, path) : null;
    const met = contains === undefined ? (text !== null) === exists : (text?.includes(contains) ?? false);
    return {
      verdict: met ? "passed" : "failed",
      expected: contains === undefined ? `${path} ${exists ? "exists" : "doesn't exist"}` : `${path} contains:\n${contains}`,
      found: text ?? [`there's no document at ${path}. There are:`, ...there].join("\n"),
      reason: met || contains === undefined || text === null ? undefined : "The document doesn't have that text in it, word for word",
    };
  },
  {
    names: ({ path }) => ({ documents: [path] }),
    problemWith: ({ exists, contains }) =>
      (exists === undefined) === (contains === undefined) ? "a document either exists or contains something: give one of the two" : undefined,
  },
);
