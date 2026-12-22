import { DatabaseSync } from "node:sqlite";

/** SQLite's code for a lock someone else has. */
const SQLITE_BUSY = 5;

export type Lock = { release(): void };

/**
 * Takes the stores for this process alone, until it releases them or ends.
 * Fails at once if another process has them.
 *
 * Both entry points that write to the stores, the server and the import, take
 * it before they open either one: the import replaces what they hold, and
 * opening the documents clears what another process has staged there.
 *
 * The lock is on an empty file beside the database, `<database>.lock`, away
 * from the vault and its sync. Node can't lock a file, but SQLite can, so it's
 * an SQLite database that never holds anything, in a transaction that never
 * ends. The kernel drops the lock when the process ends, however it ends. The
 * file stays, and means nothing by itself.
 */
export function lockStores(database: string): Lock {
  const file = `${database}.lock`;
  let connection: DatabaseSync | undefined;
  try {
    connection = new DatabaseSync(file, { timeout: 0 });
    // With its journal in memory, taking the lock changes nothing on disk once the file is there.
    connection.exec("PRAGMA journal_mode = MEMORY; BEGIN EXCLUSIVE");
  } catch (error) {
    connection?.close();
    if ((error as { errcode?: number }).errcode === SQLITE_BUSY) {
      throw new Error(`The database ${database} and its documents are in use by another process: the server, or an import. Stop it first.`, {
        cause: error,
      });
    }
    throw new Error(`${file}, which keeps other processes out, couldn't be locked: ${(error as Error).message}.`, { cause: error });
  }
  const held = connection;
  return { release: () => held.close() };
}
