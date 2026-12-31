// The stand-in for the runner editing their vault in Obsidian while a session is on.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { checkPath } from "../src/core/documents";
import type { DocumentStore } from "../src/core/stores";

/** The one point in a session at which an edit can be made, in a scenario's words. */
const WHEN = "the coach first writes to it";

export type Edit = { document: string; when: typeof WHEN; line: string };

/** How a scenario writes an edit: which document, when, and the line it adds. */
export const editSchema = z
  .strictObject({
    document: z.string().superRefine((path, context) => {
      try {
        checkPath(path);
      } catch (error) {
        context.addIssue((error as Error).message);
      }
    }),
    when: z.literal(WHEN, `write "${WHEN}", which is the only point there is`),
    "adds the line": z.string().trim().min(1).regex(/^.*$/, "it's one line"),
  })
  .transform(({ document, when, "adds the line": line }): Edit => ({ document, when, line }));

export type Obsidian = {
  /** The documents, for the server to use. */
  documents: DocumentStore;
  /** Has the runner make `edits` while `session` goes on. Fails if it ends well without all of them made. */
  editDuring(edits: Edit[], session: () => Promise<void>): Promise<void>;
};

/**
 * The runner's Obsidian on `vault`, the folder `documents` keeps its files in.
 * An edit is made as the coach's first write to its document arrives, before
 * the store looks at what's there: the coach has read the document by then,
 * and can't have seen the edit.
 */
export function obsidianOn(vault: string, documents: DocumentStore): Obsidian {
  let planned: Edit[] = [];
  return {
    documents: {
      ...documents,
      write(path, content, condition) {
        const now = planned.filter(({ document }) => document === path);
        planned = planned.filter((edit) => !now.includes(edit));
        for (const { line } of now) addLine(join(vault, path), line);
        return documents.write(path, content, condition);
      },
    },
    async editDuring(edits, session) {
      planned = edits;
      let missed: Edit[];
      try {
        await session();
      } finally {
        missed = planned;
        planned = [];
      }
      if (missed.length > 0) {
        throw new Error(missed.map(({ document }) => `The runner never edited ${document} in Obsidian, because the coach never wrote to it.`).join(" "));
      }
    },
  };
}

/** Adds `line` at the end of `file`, straight on disk as Obsidian would, or starts the file with it. */
function addLine(file: string, line: string): void {
  mkdirSync(dirname(file), { recursive: true });
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  appendFileSync(file, `${text === "" || text.endsWith("\n") ? "" : "\n"}${line}\n`);
}
