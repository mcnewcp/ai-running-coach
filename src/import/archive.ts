import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

// Where the import reads the private archive from: a checkout on disk, or a
// synthetic one in tests. Paths are relative to the archive's root and
// `/`-separated, e.g. "data/runs.csv". The reviewed extraction files are under
// "extraction/", wherever that folder really is.

export interface ArchiveSource {
  /** The file's text, or null if the archive has no such file. */
  read(path: string): string | null;
  /** The paths of every file under the `prefix` folder (e.g. "programs/"), at any depth, sorted. */
  list(prefix: string): string[];
}

/** The file's text. Fails naming the file if the archive doesn't have it. */
export function readRequired(archive: ArchiveSource, path: string): string {
  const text = archive.read(path);
  if (text === null) throw new Error(`The archive has no ${path}.`);
  return text;
}

/** The archive checkout in the `root` folder, with its extraction/ files read from the `extraction` folder. */
export function folderArchive(root: string, extraction = join(root, "extraction")): ArchiveSource {
  return {
    read(path) {
      const file = path.startsWith("extraction/") ? join(extraction, path.slice("extraction/".length)) : join(root, path);
      try {
        return readFileSync(file, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw error;
      }
    },
    list(prefix) {
      const folder = prefix.startsWith("extraction/") ? extraction : root;
      const inside = prefix.startsWith("extraction/") ? prefix.slice("extraction/".length) : prefix;
      const base = prefix.startsWith("extraction/") ? "extraction/" : "";
      const dir = join(folder, inside);
      if (!existsSync(dir)) return [];
      return readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => base + relative(folder, join(entry.parentPath, entry.name)).split(sep).join("/"))
        .filter((path) => !path.split("/").some((segment) => segment.startsWith(".")))
        .sort();
    },
  };
}
