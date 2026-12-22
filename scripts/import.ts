// The re-runnable import command: wipes and rebuilds a database file and a
// documents folder from a checkout of the private archive repo.
//
//   npm run import -- <archive> --database <file> --documents <folder> [--extraction <folder>]
//
// It exits non-zero unless every record was imported, every count matched,
// every document the record links is in the vault and every link was
// rewritten. The reports hold Athlete Record data: keep them out of anything
// public.
import { mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { folderDocumentStore } from "../src/adapters/folder";
import { openDatabase } from "../src/adapters/sqlite";
import { folderArchive, rebuildDocuments, rebuildStructuredRecord } from "../src/import";
import { documentsClean, formatDocumentsReport, formatReport, isClean } from "../src/import/report";

const USAGE = `Usage: npm run import -- <archive> --database <file> --documents <folder> [--extraction <folder>]

  <archive>              a checkout of the private archive repo
  --database <file>      the SQLite file to wipe and rebuild, created if it isn't there
  --documents <folder>   the documents folder to wipe and rebuild, created if it isn't there
  --extraction <folder>  the reviewed extraction folder, if it isn't <archive>/extraction`;

// The stores it creates hold the whole Athlete Record: only this user can open them.
process.umask(0o077);

const options = readOptions();
if (options === "help") {
  console.log(USAGE);
} else {
  const archive = folderArchive(options.archive, options.extraction);
  mkdirSync(dirname(options.database), { recursive: true });
  mkdirSync(options.documents, { recursive: true });
  const documents = folderDocumentStore(options.documents);
  const db = openDatabase(options.database);
  try {
    console.log(`Rebuilding ${options.database} from ${options.archive} (extraction: ${options.extraction})…`);
    const record = await rebuildStructuredRecord(db, archive);
    console.log(`\n${formatReport(record)}\n`);

    console.log(`Rebuilding the vault in ${options.documents}…`);
    const vault = await rebuildDocuments({ db, documents }, archive);
    console.log(`\n${formatDocumentsReport(vault)}\n`);

    process.exitCode = isClean(record) && documentsClean(vault) ? 0 : 1;
  } finally {
    db.close();
  }
}

/** The command line's options, or a usage message and exit code 2 if they're wrong. */
function readOptions() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        database: { type: "string" },
        documents: { type: "string" },
        extraction: { type: "string" },
        help: { type: "boolean" },
      },
    });
    if (values.help) return "help";
    const { database, documents } = values;
    if (positionals.length !== 1) throw new Error("Give one archive.");
    // No defaults: the import wipes what they name.
    if (!database || !documents) throw new Error("Give both --database and --documents.");
    const archive = resolve(positionals[0]!);
    return {
      archive,
      extraction: resolve(values.extraction ?? join(archive, "extraction")),
      database: resolve(database),
      documents: resolve(documents),
    };
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${USAGE}`);
    process.exit(2);
  }
}
