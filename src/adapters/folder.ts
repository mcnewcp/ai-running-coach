import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import type { DocumentStore, StoredDocument } from "../core/stores";

/**
 * The core's document store on a folder of files, which must exist. A
 * document's path is its path in the folder.
 */
export function folderDocumentStore(folder: string): DocumentStore {
  if (!statSync(folder, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(`The documents folder ${folder} doesn't exist or isn't a folder.`);
  }

  const read = (path: string): StoredDocument | null => {
    const bytes = readIfExists(join(folder, path));
    return bytes && { content: bytes.toString("utf8"), version: versionOf(bytes) };
  };

  return {
    async list(prefix) {
      return readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(folder, join(entry.parentPath, entry.name)).split(sep).join("/"))
        .filter((path) => path.startsWith(prefix))
        .sort()
        .flatMap((path) => {
          // The runner may have deleted it since the folder was read.
          const bytes = readIfExists(join(folder, path));
          return bytes ? [{ path, version: versionOf(bytes) }] : [];
        });
    },
    async read(path) {
      return read(path);
    },
    async write(path, content, condition) {
      // Nothing here awaits, so no other tool call runs between the check and the
      // write. An update can still miss an edit another program saves in that instant.
      const file = join(folder, path);
      const bytes = Buffer.from(content);
      if ("createOnly" in condition) {
        mkdirSync(dirname(file), { recursive: true });
        try {
          writeFileSync(file, bytes, { flag: "wx" });
        } catch (error) {
          if (codeOf(error) === "EEXIST") return { status: "conflict", current: read(path) };
          throw error;
        }
      } else {
        const current = read(path);
        if (current?.version !== condition.expectedVersion) return { status: "conflict", current };
        writeFileSync(file, bytes);
      }
      return { status: "written", version: versionOf(bytes) };
    },
    async delete(paths) {
      for (const path of paths) rmSync(join(folder, path), { force: true });
    },
  };
}

/** A file's version: the start of the SHA-256 of its bytes, so equal content has an equal version. */
function versionOf(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 32);
}

/** The file's bytes, or null if there's no file there: nothing, a folder, or a path through another file. */
function readIfExists(file: string): Buffer | null {
  try {
    return readFileSync(file);
  } catch (error) {
    if (["ENOENT", "EISDIR", "ENOTDIR"].includes(codeOf(error) ?? "")) return null;
    throw error;
  }
}

function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}
