// The two stores the Athlete Record lives in, as the core needs them: a
// database for the structured record and a document store for the vault. The
// core and the import's logic (src/import/) depend only on these interfaces.
// What implements them is an adapter (src/adapters/), chosen by an entry point.

/** Both stores: the whole Athlete Record. */
export type Stores = { db: Database; documents: DocumentStore };

// --- The database ------------------------------------------------------------

/** A value SQLite stores, as a statement's parameter. */
export type SqlValue = string | number | null;

/**
 * The structured Athlete Record: a SQLite database with every migration in
 * migrations/ applied and foreign keys enforced.
 */
export interface Database {
  /** One SQL statement, ready to bind and run. Its parameters are `?`, or `?1`, `?2`… */
  prepare(sql: string): Statement;
  /**
   * Runs statements prepared by this database in order, in one transaction:
   * if one fails, none of them happened. Returns each statement's rows.
   */
  batch(statements: Statement[]): Promise<unknown[][]>;
  /**
   * Runs one SELECT, with rows as arrays so columns that share a name are all
   * kept. It runs on a read-only connection, so the database refuses a write to
   * the record. If SQLite rejects the statement, fails with SQLite's own message.
   */
  select(sql: string): Promise<{ columns: string[]; rows: unknown[][] }>;
  /**
   * The names of the Athlete Record's tables, sorted. Leaves out SQLite's own
   * tables and the one that says which migrations are applied.
   */
  tables(): Promise<string[]>;
}

/** A prepared SQL statement. */
export interface Statement {
  /** The statement with its parameters set, in order. */
  bind(...values: SqlValue[]): Statement;
  /** Runs it and returns the first row, or null if there are none. */
  first<Row>(): Promise<Row | null>;
  /** Runs it and returns every row. */
  all<Row>(): Promise<Row[]>;
  /** Runs it for its effect. */
  run(): Promise<void>;
}

// --- The document store --------------------------------------------------------

/** A file's content and the version it's at. */
export type StoredDocument = {
  /** The text exactly as stored, including a byte order mark if it has one. */
  content: string;
  version: string;
};

/**
 * When a write may go ahead: only if no document exists yet, or only if the
 * document is still at the version the caller read.
 */
export type WriteCondition = { createOnly: true } | { expectedVersion: string };

/** What a write did: wrote the document, or wrote nothing because its condition didn't hold. */
export type StoreWriteResult =
  | { status: "written"; version: string }
  | {
      status: "conflict";
      /** The document as it is now, or null if there's none at the path. */
      current: StoredDocument | null;
    };

/** What a delete did: made sure there's no file, or nothing because the file wasn't at the expected version. */
export type StoreDeleteResult = { status: "deleted" } | { status: "conflict"; current: StoredDocument };

/**
 * The runner's vault: text files by path, relative to the vault and separated
 * by `/`. The runner edits the same files in Obsidian at any time.
 *
 * A version identifies a file's content: it changes when the content does, and
 * equal content has an equal version. It's made of letters, digits and `-`.
 *
 * The core checks every path before it gets here (`checkPath`, and
 * `checkNewPath` to create), so a store only needs the rules of its own
 * storage. It fails with a `DomainError` that says why when there's something
 * at a path that it won't use as a document, like a symlink or a file that's too large.
 */
export interface DocumentStore extends DocumentReader {
  /**
   * Writes the file at `path` if `condition` holds, else writes nothing and
   * returns the conflict. A create can never overwrite anything, and an update
   * checks the condition as late as its storage allows. A reader sees the old
   * file or the new one, never part of one, and writing the content that's
   * already there changes nothing. Creating fails if the path differs only by
   * case from one that's there (`isSameName`).
   */
  write(path: string, content: string, condition: WriteCondition): Promise<StoreWriteResult>;
  /**
   * Deletes the file at `path` if it's still at `expectedVersion`, checked as
   * late as the storage allows, else deletes nothing and returns the conflict.
   * No file at `path` is fine: it's gone already.
   */
  delete(path: string, expectedVersion: string): Promise<StoreDeleteResult>;
}

/** The part of a document store that changes nothing. */
export interface DocumentReader {
  /**
   * Every file whose path starts with `prefix` (which can end partway through
   * a name), sorted by path. It may include files that aren't documents, like
   * Obsidian's settings: the core leaves them out. A file the store wouldn't
   * read isn't listed.
   */
  list(prefix: string): Promise<{ path: string; version: string }[]>;
  /** The file at `path`, or null if there isn't one. */
  read(path: string): Promise<StoredDocument | null>;
  /**
   * Fails, as `write` would, if a document with this content can't be put at
   * `path` once the documents at `leaving` have been deleted.
   */
  check(path: string, content: string, leaving: ReadonlySet<string>): Promise<void>;
}
