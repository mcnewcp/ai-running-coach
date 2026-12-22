import { createHash, randomUUID } from "node:crypto";
import { closeSync, fsyncSync, linkSync, lstatSync, openSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { getSystemErrorMessage } from "node:util";
import { isSameName } from "../core/document-names";
import type { DocumentReader, DocumentStore, StoredDocument, StoreWriteResult } from "../core/stores";
import { codeOf, MAX_BYTES, NotADocument, OpenFolder, textOf } from "./open-folder";

/**
 * Where a write is staged, in the documents folder so that putting it in place
 * is one step on one filesystem. Obsidian Sync skips hidden folders.
 */
const STAGING = ".coach-staging";
/** The name of a staged file. Only files named like this are cleaned up. */
const STAGED = /^[0-9a-f-]{36}\.staged$/;

/**
 * Looks at the documents folder as the store below does, without opening it
 * for writing: nothing on disk changes, not even what a crash left staged. A
 * folder that isn't there yet has no documents.
 */
export function folderDocumentReader(folder: string): DocumentReader {
  const access = accessTo(folder);
  if (lstatSync(access.root, { throwIfNoEntry: false })) return readerOf(access);
  return {
    list: async () => [],
    read: async () => null,
    check: async (path, content) => void bytesOf(path, content),
  };
}

function readerOf({ inFolder, onTheWay, read, refuseSameName }: Access): DocumentReader {
  return {
    async list(prefix) {
      const documents: { path: string; version: string }[] = [];
      const visit = (folder: OpenFolder) => {
        for (const entry of folder.entries()) {
          if (entry.name.startsWith(".")) continue;
          const path = folder.path(entry.name);
          if (entry.isDirectory() && `${path}/`.startsWith(prefix)) {
            // It may have gone, or become something else, since the folder was read.
            const inside = unlessNotADocument(() => folder.enter(entry.name));
            if (inside === null) continue;
            try {
              visit(inside);
            } finally {
              inside.close();
            }
          } else if (entry.isFile() && path.endsWith(".md") && path.startsWith(prefix)) {
            const bytes = unlessNotADocument(() => folder.read(entry.name));
            if (bytes !== null) documents.push({ path, version: versionOf(bytes) });
          }
        }
      };
      explained(() => inFolder(prefix.split("/").slice(0, -1), (start) => start && visit(start)));
      return documents.sort((a, b) => (a.path < b.path ? -1 : 1));
    },
    async read(path) {
      return explained(() => stored(read(locate(path))));
    },
    async check(path, content, leaving) {
      bytesOf(path, content);
      const location = locate(path);
      explained(() => {
        if (read(location) !== null) return;
        refuseSameName(location, leaving);
        onTheWay(location, (folder, name, isLast) => {
          const there = folder.stats(name);
          if (!there || leaving.has(folder.path(name))) return;
          if (isLast) throw new NotADocument(path, "it's a folder");
          if (!there.isDirectory()) throw new NotADocument(folder.path(name), "it's a file, not a folder");
        });
      });
    },
  };
}

/**
 * The core's document store on a folder of files, which must exist and not be
 * a symlink. A document's path is its path in the folder. The folder is shared
 * (ADR 0005): a sync client and the runner's edits can change any file in it
 * at any time, so
 *
 * - a write is staged and flushed to disk, then put in place whole, by a hard
 *   link when creating (which fails if anything is there) and a rename when
 *   updating;
 * - symlinks are never followed, and only regular UTF-8 files within the size
 *   limit are read, listed or replaced;
 * - what it creates is private to the user it runs as.
 *
 * One gap can't be closed: Node has no rename or delete that checks what's
 * there, so an edit saved in the instant between the last read and the rename
 * or the delete is lost. Nothing but those two calls and a comparison is in between.
 *
 * Opening the store clears away writes a crash left staged, so don't open one
 * on a folder another process is writing to: a write it had staged would fail.
 *
 * `onStaged` is for tests: it's called when a write is staged and about to be
 * put in place.
 */
export function folderDocumentStore(folder: string, { onStaged }: { onStaged?: () => void } = {}): DocumentStore {
  const access = accessTo(folder);
  const { root, inFolder, inNewFolder, read, refuseSameName } = access;

  /**
   * Stages `bytes`, flushed to disk, and calls `place` to put the file at
   * `staged` in place. Whatever `place` did, nothing stays staged.
   */
  function stage<T>(bytes: Buffer, place: (staged: string) => T): T {
    return inNewFolder([STAGING], (staging) => {
      const staged = staging.at(`${randomUUID()}.staged`);
      const descriptor = openSync(staged, "wx", 0o600);
      try {
        try {
          writeFileSync(descriptor, bytes);
          fsyncSync(descriptor);
        } finally {
          closeSync(descriptor);
        }
        onStaged?.();
        return place(staged);
      } finally {
        unlinkIfThere(staged);
      }
    });
  }

  function create(location: Location, bytes: Buffer): StoreWriteResult {
    const { path, folders, name } = location;
    const existing = read(location);
    if (existing !== null) return conflict(existing);
    return stage(bytes, (staged) => {
      refuseSameName(location);
      return inNewFolder(folders, (folder) => {
        try {
          linkSync(staged, folder.at(name));
        } catch (error) {
          if (codeOf(error) !== "EEXIST") throw error;
          if (folder.stats(name)?.isDirectory()) throw new NotADocument(path, "it's a folder");
          return conflict(folder.read(name));
        }
        folder.flush();
        return written(bytes);
      });
    });
  }

  function update(location: Location, bytes: Buffer, expectedVersion: string): StoreWriteResult {
    const { folders, name } = location;
    const expected = read(location);
    if (expected === null || versionOf(expected) !== expectedVersion) return conflict(expected);
    // Nothing to write, so nothing for the sync client to notice.
    if (expected.equals(bytes)) return written(bytes);
    return stage(bytes, (staged) =>
      inFolder(folders, (folder) => {
        // Straight before the rename, with nothing in between that could wait.
        if (!folder?.bytes(name)?.equals(expected)) return conflict(folder?.read(name) ?? null);
        renameSync(staged, folder.at(name));
        folder.flush();
        return written(bytes);
      }),
    );
  }

  // Also fails on a folder it can't write to.
  try {
    explained(() =>
      inNewFolder([STAGING], (staging) => {
        for (const { name } of staging.entries()) if (STAGED.test(name)) unlinkIfThere(staging.at(name));
      }),
    );
  } catch (error) {
    throw new Error(`${(error as Error).message} The folder is ${root}.`, { cause: error });
  }

  // Nothing below awaits partway, so no other tool call runs in the middle of one.
  return {
    ...readerOf(access),
    async write(path, content, condition) {
      const bytes = bytesOf(path, content);
      return explained(() =>
        "createOnly" in condition
          ? create(locate(path), bytes)
          : update(locate(path), bytes, condition.expectedVersion),
      );
    },
    async delete(path, expectedVersion) {
      const { folders, name } = locate(path);
      return explained(() =>
        inFolder(folders, (folder) => {
          // Like a write, never on what isn't a document.
          const bytes = folder?.read(name);
          if (!folder || !bytes) return { status: "deleted" };
          if (versionOf(bytes) !== expectedVersion) return { status: "conflict", current: stored(bytes)! };
          unlinkIfThere(folder.at(name));
          folder.flush();
          return { status: "deleted" };
        }),
      );
    },
  };
}

/** How to get to what's in the documents folder, one folder at a time. */
type Access = {
  /** The documents folder's own path on this machine. */
  root: string;
  /**
   * Calls `use` with the folder at `folders`, or null if there's none. Opened
   * afresh each time, so that it's the folder that is there now.
   */
  inFolder<T>(folders: string[], use: (folder: OpenFolder | null) => T): T;
  /** Calls `use` with the folder at `folders`, creating what isn't there. */
  inNewFolder<T>(folders: string[], use: (folder: OpenFolder) => T): T;
  /**
   * Calls `use` for each name in the path of `location`, from the first folder's
   * to its own (`isLast`), with the folder that name is in. Leaves out names
   * whose folder isn't there.
   */
  onTheWay(location: Location, use: (folder: OpenFolder, name: string, isLast: boolean) => void): void;
  /** The bytes of the document at `location`, or null if there's none. */
  read(location: Location): Buffer | null;
  /**
   * Fails if a new document at `location` would differ only by case from what's
   * there: from the document, or from a folder on the way to it, which other
   * devices would merge with the new one. What's at the paths `leaving` won't
   * be there by then.
   */
  refuseSameName(location: Location, leaving?: ReadonlySet<string>): void;
};

function accessTo(documents: string): Access {
  // Resolved, because a `/` at the end would follow a symlink.
  const root = resolve(documents);

  function inFolder<T>(folders: string[], use: (folder: OpenFolder | null) => T): T {
    return within(folders, (folder, name) => folder.enter(name), use);
  }

  function inNewFolder<T>(folders: string[], use: (folder: OpenFolder) => T): T {
    return within(folders, (folder, name) => folder.enterOrCreate(name), (folder) => use(folder!));
  }

  function within<T>(
    folders: string[],
    enter: (folder: OpenFolder, name: string) => OpenFolder | null,
    use: (folder: OpenFolder | null) => T,
  ): T {
    let current = OpenFolder.documents(root);
    try {
      for (const name of folders) {
        const next = enter(current, name);
        if (next === null) return use(null);
        current.close();
        current = next;
      }
      return use(current);
    } finally {
      current.close();
    }
  }

  function onTheWay({ folders, name }: Location, use: (folder: OpenFolder, name: string, isLast: boolean) => void): void {
    [...folders, name].forEach((segment, depth) =>
      inFolder(folders.slice(0, depth), (folder) => folder && use(folder, segment, depth === folders.length)),
    );
  }

  const read = ({ folders, name }: Location) => inFolder(folders, (folder) => folder?.read(name) ?? null);

  function refuseSameName(location: Location, leaving: ReadonlySet<string> = new Set()): void {
    onTheWay(location, (folder, name) => {
      const other = folder
        .entries()
        .find((entry) => entry.name !== name && isSameName(entry.name, name) && !leaving.has(folder.path(entry.name)));
      if (!other) return;
      const problem = `"${folder.path(other.name)}" is there, and the runner's other devices can't tell the two names apart`;
      throw new NotADocument(location.path, problem);
    });
  }

  return { root, inFolder, inNewFolder, onTheWay, read, refuseSameName };
}

/** A path, and the folders and the name it's made of. */
type Location = { path: string; folders: string[]; name: string };

function locate(path: string): Location {
  const segments = path.split("/");
  return { path, folders: segments.slice(0, -1), name: segments.at(-1)! };
}

/** A file's version: the start of the SHA-256 of its bytes, so equal content has an equal version. */
function versionOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 32);
}

function stored(bytes: Buffer | null): StoredDocument | null {
  return bytes && { content: textOf(bytes)!, version: versionOf(bytes) };
}

const written = (bytes: Buffer): StoreWriteResult => ({ status: "written", version: versionOf(bytes) });
const conflict = (current: Buffer | null): StoreWriteResult => ({ status: "conflict", current: stored(current) });

/** `content` as the bytes to store at `path`. Fails if they couldn't be read back as a document. */
function bytesOf(path: string, content: string): Buffer {
  if (!content.isWellFormed()) throw new NotADocument(path, "its content has a character UTF-8 can't store");
  const bytes = Buffer.from(content);
  if (bytes.length > MAX_BYTES) throw new NotADocument(path, "its content is larger than 1 MiB");
  return bytes;
}

/** What `use` returns. If the system fails it, says how without its message, which has a path on this machine. */
function explained<T>(use: () => T): T {
  try {
    return use();
  } catch (error) {
    const { code, errno } = error as NodeJS.ErrnoException;
    if (code === undefined || errno === undefined) throw error;
    throw new Error(`The documents folder couldn't be used: ${getSystemErrorMessage(errno)} (${code}).`, { cause: error });
  }
}

function unlinkIfThere(file: string): void {
  try {
    unlinkSync(file);
  } catch (error) {
    if (codeOf(error) !== "ENOENT") throw error;
  }
}

/** What `find` returns, or null if what it finds isn't a document. */
function unlessNotADocument<T>(find: () => T): T | null {
  try {
    return find();
  } catch (error) {
    if (error instanceof NotADocument) return null;
    throw error;
  }
}
