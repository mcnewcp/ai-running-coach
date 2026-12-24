// The server's entry point: `npm start`.
import { folderDocumentStore } from "./adapters/folder";
import { lockStores } from "./adapters/lock";
import { openDatabase } from "./adapters/sqlite";
import { backupWarning } from "./backup-state";
import { readConfig } from "./config";
import { serve } from "./server";

// Whatever the server creates, the database included, only its own user can open.
process.umask(0o077);

try {
  const config = readConfig(process.env);
  // Before either store is opened, which already changes them.
  const lock = lockStores(config.database);
  // Before the database, which would be created even if the folder is missing.
  const documents = folderDocumentStore(config.documents);
  const db = openDatabase(config.database);
  const server = await serve({ db, documents }, config.address, () => (config.backupState === null ? null : backupWarning(config.backupState, new Date())));
  console.log(`Serving the MCP tools on ${server.url}`);

  let stopping = false;
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, async () => {
      if (stopping) return;
      stopping = true;
      await server.close();
      db.close();
      lock.release();
    });
  }
} catch (error) {
  console.error(`The server didn't start: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
