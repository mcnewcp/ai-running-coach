import { z } from "zod";
import { checkPath } from "../../src/core/documents";
import { documentPaths, documentText } from "../reading";
import { defineKind, type Finding } from "./kind";

/** A document's path. One that can't be a document's would never be there, whatever the coach did. */
const path = z.string().superRefine((path, context) => {
  try {
    checkPath(path);
  } catch (error) {
    context.addIssue((error as Error).message);
  }
});

const text = z.string().trim().min(1).optional();

/**
 * A Document expectation: a document exists, or doesn't, or contains some text
 * word for word, or mentions something in any capitals. Those two can be about
 * what's `under` a heading only.
 */
export const document = defineKind(
  "document",
  { path, exists: z.boolean().optional(), under: text, contains: text, mentions: text },
  async ({ path, exists, under, contains, mentions }, { tools }) => {
    const there = await documentPaths(tools);
    const found = there.includes(path) ? await documentText(tools, path) : null;
    const finding = (expected: string, reason: string | undefined, met = reason === undefined && found !== null): Finding => ({
      verdict: met ? "passed" : "failed",
      expected: `${path} ${expected}`,
      found: found ?? [`there's no document at ${path}. There are:`, ...there].join("\n"),
      reason,
    });
    if (exists !== undefined) return finding(exists ? "exists" : "doesn't exist", undefined, (found !== null) === exists);

    const where = under === undefined ? "" : `, under a heading with ${JSON.stringify(under)}`;
    const expected = contains === undefined ? `mentions${where}:\n${mentions}` : `contains${where}:\n${contains}`;
    if (found === null) return finding(expected, undefined);
    const parts = under === undefined ? [found] : partsUnder(found, under);
    if (parts.length === 0) return finding(expected, `The document has no heading with ${JSON.stringify(under)}`);
    if (parts.some((part) => (contains === undefined ? wholeWords(mentions!).test(part) : part.includes(contains)))) return finding(expected, undefined);
    const what = under === undefined ? "The document" : `What's under the heading with ${JSON.stringify(under)}`;
    return finding(expected, contains === undefined ? `${what} doesn't mention that` : `${what} doesn't have that text in it, word for word`);
  },
  {
    names: ({ path }) => ({ documents: [path] }),
    problemWith: ({ exists, under, contains, mentions }) => {
      if ([exists, contains, mentions].filter((field) => field !== undefined).length !== 1) return "a document exists, contains something or mentions something: give one of the three";
      if (under !== undefined && exists !== undefined) return `"under" goes with "contains" or "mentions"`;
      return undefined;
    },
  },
);

/** Each heading of a Markdown text that has `words` in it, with all that's under it: up to the next heading that's no deeper. */
function partsUnder(text: string, words: string): string[] {
  const lines = text.split("\n");
  const depth = (line: string) => /^(#{1,6}) /.exec(line)?.[1]!.length;
  return lines.flatMap((line, from) => {
    const own = depth(line);
    if (own === undefined || !wholeWords(words).test(line)) return [];
    const length = lines.slice(from + 1).findIndex((other) => (depth(other) ?? Infinity) <= own);
    return [lines.slice(from, length < 0 ? undefined : from + 1 + length).join("\n")];
  });
}

/** `words` in any capitals, and not as part of a longer word. */
const wholeWords = (words: string): RegExp =>
  new RegExp(String.raw`(?<![\p{L}\p{N}])${words.replace(/[\\^$.*+?()[\]{}|/]/g, String.raw`\$&`)}(?![\p{L}\p{N}])`, "iu");
