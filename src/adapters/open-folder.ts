import {
  closeSync,
  constants,
  type Dirent,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  type Stats,
} from "node:fs";
import { DomainError } from "../core/errors";

const { O_RDONLY, O_DIRECTORY, O_NOFOLLOW, O_NONBLOCK } = constants;

/** The largest file read or written, in bytes: well under what one MCP request (4 MiB) and Obsidian Sync (5 MB) can carry. */
export const MAX_BYTES = 1024 * 1024;

/** Something in the folder the tools leave alone: a symlink, a file that's too large, and so on. */
export class NotADocument extends DomainError {
  constructor(path: string, problem: string) {
    super(`The document tools can't use "${path}": ${problem}.`);
  }
}

/**
 * A folder held open, inside the documents folder or the documents folder
 * itself. Everything in it is looked up by name from the open folder, one
 * folder at a time, and a symlink is never followed. So whatever changes on
 * disk meanwhile, a name can't lead out of the documents folder.
 *
 * Node has no `openat`, so a name is looked up through `/proc/self/fd`, which
 * only Linux has.
 */
export class OpenFolder {
  private constructor(
    private readonly descriptor: number,
    /** The folder's path in the documents folder, ending in `/`, or empty for the documents folder itself. */
    private readonly prefix: string,
  ) {}

  /** Opens the documents folder. Fails if there's none at `path`, an absolute path with no `/` at the end, or it's a symlink. */
  static documents(path: string): OpenFolder {
    if (!existsSync("/proc/self/fd")) throw new DomainError("The documents folder needs Linux, with /proc mounted.");
    const stats = lstatSync(path, { throwIfNoEntry: false });
    if (stats === undefined) throw new DomainError("The documents folder doesn't exist.");
    if (stats.isSymbolicLink()) throw new DomainError("The documents folder is a symlink. It must be the folder itself.");
    if (!stats.isDirectory()) throw new DomainError("The documents folder isn't a folder.");
    const folder = new OpenFolder(openSync(path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW), "");
    // A path normally can't lead to a deleted folder, but one bound into the
    // service's fence does. It would look empty, as if there were no documents.
    if (fstatSync(folder.descriptor).nlink === 0) {
      folder.close();
      throw new DomainError("The documents folder was deleted while the server was running. Restart the server to use the one that's there now.");
    }
    return folder;
  }

  close(): void {
    closeSync(this.descriptor);
  }

  /** Where `name` in this folder is, for a filesystem call that doesn't follow a symlink there. */
  at(name: string): string {
    return `/proc/self/fd/${this.descriptor}/${name}`;
  }

  /** The path of `name` in the documents folder. */
  path(name: string): string {
    return this.prefix + name;
  }

  /** Makes the names in the folder survive a power cut. */
  flush(): void {
    fsyncSync(this.descriptor);
  }

  /** What's in the folder, in no particular order. Nothing, if the folder has been deleted since it was opened. */
  entries(): Dirent[] {
    return ifThere(() => readdirSync(this.at("."), { withFileTypes: true })) ?? [];
  }

  /** What `name` is, or null if there's nothing there. */
  stats(name: string): Stats | null {
    return ifThere(() => lstatSync(this.at(name)));
  }

  /** Opens the folder `name` in this one, or returns null if there's no folder there. Fails if it's a symlink. */
  enter(name: string): OpenFolder | null {
    try {
      const descriptor = ifThere(() => openSync(this.at(name), O_RDONLY | O_DIRECTORY | O_NOFOLLOW));
      return descriptor === null ? null : new OpenFolder(descriptor, `${this.path(name)}/`);
    } catch (error) {
      if (codeOf(error) !== "ENOTDIR") throw error;
      if (this.stats(name)?.isSymbolicLink()) throw new NotADocument(this.path(name), "it's a symlink");
      return null;
    }
  }

  /** Opens the folder `name` in this one, creating it, private to this user, if there's nothing there. */
  enterOrCreate(name: string): OpenFolder {
    const existing = this.enter(name);
    if (existing) return existing;
    try {
      mkdirSync(this.at(name), { mode: 0o700 });
      this.flush();
    } catch (error) {
      if (codeOf(error) !== "EEXIST") throw error;
    }
    const created = this.enter(name);
    if (!created) throw new NotADocument(this.path(name), "it's a file, not a folder");
    return created;
  }

  /**
   * The bytes of the document `name`, or null if there's nothing there or it's
   * a folder. Fails if it's anything but a regular file of UTF-8 text within
   * the size limit.
   */
  read(name: string): Buffer | null {
    const bytes = this.bytes(name);
    if (bytes !== null && textOf(bytes) === null) throw new NotADocument(this.path(name), "it isn't UTF-8 text");
    return bytes;
  }

  /** Like `read`, without checking that the bytes are text. */
  bytes(name: string): Buffer | null {
    const refuse = (problem: string) => new NotADocument(this.path(name), problem);
    let descriptor: number | null;
    try {
      // Without O_NONBLOCK, opening a named pipe would wait for a writer.
      descriptor = ifThere(() => openSync(this.at(name), O_RDONLY | O_NOFOLLOW | O_NONBLOCK));
    } catch (error) {
      if (codeOf(error) === "ELOOP") throw refuse("it's a symlink");
      if (codeOf(error) === "ENXIO") throw refuse("it isn't a regular file");
      throw error;
    }
    if (descriptor === null) return null;
    try {
      const stats = fstatSync(descriptor);
      if (stats.isDirectory()) return null;
      if (!stats.isFile()) throw refuse("it isn't a regular file");
      if (stats.size > MAX_BYTES) throw refuse("it's larger than 1 MiB");
      return readFileSync(descriptor);
    } finally {
      closeSync(descriptor);
    }
  }
}

/** The text `bytes` hold, including a byte order mark if they start with one, or null if they aren't UTF-8. */
export function textOf(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** An error's code, like `ENOENT`, if it came from the system. */
export function codeOf(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException).code;
}

/** What `find` returns, or null if it fails because there's nothing there, or couldn't be with a name that long. */
function ifThere<T>(find: () => T): T | null {
  try {
    return find();
  } catch (error) {
    if (codeOf(error) === "ENOENT" || codeOf(error) === "ENAMETOOLONG") return null;
    throw error;
  }
}
