import { isDeepStrictEqual } from "node:util";
import { parse } from "yaml";
import { z } from "zod";
import { checkPath } from "../../src/core/documents";
import { documentPaths, documentText } from "../reading";
import { jsonWithoutPrivate } from "../report/private";
import { defineKind, type Finding } from "./kind";
import { cellsAt, milesIn } from "./table";

/** A document's path. One that can't be a document's would never be there, whatever the coach did. */
export const documentPath = z.string().superRefine((path, context) => {
  try {
    checkPath(path);
  } catch (error) {
    context.addIssue((error as Error).message);
  }
});

const text = z.string().trim().min(1);

/**
 * A Document expectation: a document exists, or doesn't, or contains some text
 * word for word, or is all of what's given (its properties, and the text below
 * them) and nothing else, or has so many miles in a table (table.ts says how that's read).
 */
export const document = defineKind(
  "document",
  {
    path: documentPath,
    exists: z.boolean().optional(),
    contains: text.optional(),
    is: z.strictObject({ properties: z.record(z.string(), z.unknown()), text }).optional(),
    "in the table": z.strictObject({ row: text, column: text, miles: z.number().positive() }).optional(),
  },
  async ({ path, exists, contains, is, "in the table": cell }, { tools }) => {
    const there = await documentPaths(tools);
    const found = there.includes(path) ? await documentText(tools, path) : null;
    const finding = (expected: string, reason: string | undefined, met = reason === undefined && found !== null): Finding => ({
      verdict: met ? "passed" : "failed",
      expected: `${path} ${expected}`,
      found: found ?? [`there's no document at ${path}. There are:`, ...there].join("\n"),
      reason,
    });
    if (exists !== undefined) return finding(exists ? "exists" : "doesn't exist", undefined, (found !== null) === exists);
    if (contains !== undefined) {
      return finding(`contains:\n${contains}`, found === null || found.includes(contains) ? undefined : "The document doesn't have that text in it, word for word");
    }
    if (is !== undefined) {
      return finding(`is, in all:\n${jsonWithoutPrivate(is.properties)}\n\n${is.text}`, found === null ? undefined : whyNotAll(found, is));
    }
    const { row, column, miles } = cell!;
    return finding(
      `has ${miles} miles in its table, in the row ${JSON.stringify(row)} and the column ${JSON.stringify(column)}`,
      found === null ? undefined : whyOther(cellsAt(found, row, column), miles),
    );
  },
  {
    names: ({ path }) => ({ documents: [path] }),
    problemWith: ({ exists, contains, is, "in the table": cell }) =>
      [exists, contains, is, cell].filter((field) => field !== undefined).length === 1
        ? undefined
        : `a document exists, contains something, is something or has miles "in the table": give one of the four`,
  },
);

/**
 * Why a document isn't made of just these properties, in any order, and this
 * text below them, or undefined if it is. Empty lines around the text don't count.
 */
function whyNotAll(found: string, { properties, text }: { properties: Record<string, unknown>; text: string }): string | undefined {
  const [whole = "", frontmatter = ""] = /^---[^\S\n]*\n(.*?\n)?---[^\S\n]*(?:\n|$)/s.exec(found) ?? [];
  let has: unknown;
  try {
    has = parse(frontmatter) ?? {};
  } catch (error) {
    return `Its properties can't be read: ${(error as Error).message}`;
  }
  if (!isDeepStrictEqual(has, properties)) return `Its properties are ${jsonWithoutPrivate(has)}`;
  return found.slice(whole.length).trim() === text ? undefined : "The text below its properties isn't the same, word for word";
}

/** Why a cell isn't there with so many `miles`, or undefined if it is. If there are several, none may say something else. */
function whyOther(cells: string[], miles: number): string | undefined {
  if (cells.length === 0) return "The document has no table with that row and that column";
  const other = cells.find((cell) => milesIn(cell) !== miles);
  return other === undefined ? undefined : `The cell has ${jsonWithoutPrivate(other)}`;
}
