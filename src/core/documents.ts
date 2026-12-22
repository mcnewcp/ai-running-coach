import { newNameProblem } from "./document-names";
import { DomainError } from "./errors";
import type { DocumentReader, DocumentStore, WriteCondition } from "./stores";

/**
 * The unstructured Athlete Record: markdown documents in the document store,
 * laid out as the runner's Obsidian vault (README, "Documents"). A document's
 * path is its Obsidian path.
 */

/** A document and the version it was read at. */
export type Document = {
  path: string;
  content: string;
  /** Opaque. Pass it back to `writeDocument` to update the document. */
  version: string;
};

export type WriteResult =
  | { status: "written"; path: string; version: string }
  | {
      /** Nothing was written. Merge with the current content and retry. */
      status: "conflict";
      path: string;
      message: string;
      /** The current content, or null if there's no document at `path`. */
      content: string | null;
      /** The current version, or null if there's no document at `path`. */
      version: string | null;
    };

/**
 * Fails unless `path` is a markdown document's path inside the vault: relative,
 * `/`-separated, with no empty, `.`, `..` or hidden segments (which keeps
 * Obsidian's own `.obsidian/` settings out of reach), and ending in `.md`.
 */
export function checkPath(path: string): void {
  refusePath(path, pathProblem(path));
}

/**
 * Fails unless a new document can be at `path`: a document's path whose names
 * work on every device the vault syncs to and in Obsidian's links. Whether one
 * that differs only by case is there already is for the store to check.
 */
export function checkNewPath(path: string): void {
  refusePath(path, pathProblem(path) ?? newNameProblem(path.split("/")));
}

function refusePath(path: string, problem: string | undefined): void {
  if (problem === undefined) return;
  throw new DomainError(
    `"${path}" is not a valid document path: ${problem}. Example: "Programs/2026-01-base/Plans/week-01.md".`,
  );
}

/** Why `path` isn't a document path, or undefined if it is one. */
function pathProblem(path: string): string | undefined {
  if (!path.endsWith(".md")) return "it must be a markdown file ending in .md";
  return folderProblem(path.split("/"));
}

/** Why `segments` aren't a path inside the vault, or undefined if they are. */
function folderProblem(segments: string[]): string | undefined {
  for (const segment of segments) {
    if (segment === "") return "it must be relative, with no empty folder names";
    if (segment.startsWith(".")) return "no folder or file name may start with a dot";
    if (segment.includes("\\")) return "separate folders with /, not \\";
    if (/\p{Cc}/u.test(segment)) return "it has a control character";
  }
  return undefined;
}

/** A document's path and current version, as listed. */
export type DocumentEntry = { path: string; version: string };

/**
 * Lists the documents whose paths start with `prefix` (the whole vault if it's
 * empty), sorted by path. Anything that isn't a document, like Obsidian's
 * `.obsidian/` settings or an image, is left out.
 */
export async function listDocuments(store: DocumentReader, prefix: string): Promise<DocumentEntry[]> {
  // A trailing `/` (or nothing at all) is fine: "everything in this folder".
  const segments = prefix === "" ? [] : prefix.split("/");
  if (segments.at(-1) === "" && segments.length > 1) segments.pop();
  const problem = folderProblem(segments);
  if (problem !== undefined) {
    throw new DomainError(`"${prefix}" is not a valid prefix: ${problem}. Example: "Programs/2026-01-base/Plans/".`);
  }

  return (await store.list(prefix)).filter(({ path }) => pathProblem(path) === undefined);
}

/** Reads the document at `path`, or fails if there isn't one. */
export async function readDocument(store: DocumentStore, path: string): Promise<Document> {
  const document = await findDocument(store, path);
  if (document === null) throw new DomainError(`There's no document at "${path}".`);
  return document;
}

/** Reads the document at `path`, or returns null if there isn't one. */
export async function findDocument(store: DocumentReader, path: string): Promise<Document | null> {
  checkPath(path);
  const stored = await store.read(path);
  if (stored === null) return null;
  return { path, content: withoutByteOrderMark(stored.content), version: stored.version };
}

/** What some editors start a file with. It isn't part of the text, so documents are read without it. */
const BYTE_ORDER_MARK = "\uFEFF";

export function withoutByteOrderMark(content: string): string {
  return content.startsWith(BYTE_ORDER_MARK) ? content.slice(1) : content;
}

/**
 * `content` as an update of the document at `path` stores it: with a byte order
 * mark if the file has one. Whoever read it didn't see the mark, so writing the
 * same content back would otherwise change the file.
 */
async function withItsByteOrderMark(store: DocumentStore, path: string, content: string): Promise<string> {
  const current = await store.read(path);
  return current?.content.startsWith(BYTE_ORDER_MARK) ? BYTE_ORDER_MARK + withoutByteOrderMark(content) : content;
}

/**
 * The condition a write asks for: `createOnly: true` to create a document, or
 * the `expectedVersion` it read to update one. Fails unless exactly one is
 * given, so a write can never skip the check by giving neither.
 */
export function writeCondition(request: { createOnly?: boolean; expectedVersion?: string }): WriteCondition {
  const creating = request.createOnly === true;
  if (creating === (request.expectedVersion !== undefined)) {
    throw new DomainError(
      "Pass exactly one of create_only: true (to create a new document) or " +
        "expected_version (to update one, with the version you read).",
    );
  }
  return creating ? { createOnly: true } : { expectedVersion: request.expectedVersion! };
}

/**
 * Writes the document at `path` if `condition` holds, else writes nothing and
 * returns a conflict with the current document, so the caller can merge and
 * retry. This is what keeps the runner's Obsidian edits from being silently
 * overwritten (ADR 0005). The store checks the condition as it writes.
 */
export async function writeDocument(
  store: DocumentStore,
  request: { path: string; content: string; condition: WriteCondition },
): Promise<WriteResult> {
  const { path, condition } = request;
  const createOnly = "createOnly" in condition;
  if (createOnly) checkNewPath(path);
  else checkPath(path);
  if (!createOnly && !/^[0-9A-Za-z-]+$/.test(condition.expectedVersion)) {
    throw new DomainError(
      `"${condition.expectedVersion}" is not a document version. Use the version returned when you read the document.`,
    );
  }
  // If the file changes in between, the store's own check makes it a conflict.
  const content = createOnly ? request.content : await withItsByteOrderMark(store, path, request.content);
  const result = await store.write(path, content, condition);
  if (result.status === "written") return { status: "written", path, version: result.version };

  const { current } = result;
  const why = createOnly
    ? "already exists"
    : current === null
      ? "no longer exists"
      : "changed since you read it";
  return {
    status: "conflict",
    path,
    message: `"${path}" ${why}. Nothing was written.`,
    content: current === null ? null : withoutByteOrderMark(current.content),
    version: current?.version ?? null,
  };
}
