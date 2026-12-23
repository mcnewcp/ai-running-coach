// The re-runnable import command: makes a database file and a documents folder
// what a checkout of the private archive repo says they should be.
//
//   npm run import -- <archive> --database <file> --documents <folder> [--extraction <folder>] [--dry-run | --yes]
//
// It works out every change first, says what it will do and asks. It exits
// non-zero unless every record was imported, every count matched, every
// document the record links is in the vault and every link was rewritten. The
// reports hold Athlete Record data: they're only printed, so keep them out of
// anything public.
import { existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { folderDocumentReader, folderDocumentStore } from "../src/adapters/folder";
import { lockStores } from "../src/adapters/lock";
import { type ClosableDatabase, openDatabase, readDatabase, temporaryDatabase } from "../src/adapters/sqlite";
import {
  applyDocuments,
  checkDocuments,
  countRows,
  folderArchive,
  planDocuments,
  rebuildStructuredRecord,
  replaceRecord,
  sameRecord,
} from "../src/import";
import {
  documentsClean,
  formatCounts,
  formatDocumentsPlan,
  formatDocumentsReport,
  formatReport,
  isClean,
} from "../src/import/report";

const USAGE = `Usage: npm run import -- <archive> --database <file> --documents <folder> [--extraction <folder>] [--dry-run | --yes]

  <archive>              a checkout of the private archive repo
  --database <file>      the SQLite file to rebuild, created if it isn't there
  --documents <folder>   the documents folder to rebuild, created if it isn't there
  --extraction <folder>  the reviewed extraction folder, if it isn't <archive>/extraction
  --dry-run              say what would change, and change nothing
  --yes                  don't ask before changing anything`;

// The stores it creates hold the whole Athlete Record: only this user can open them.
process.umask(0o077);

const options = readOptions();
if (options === "help") {
  console.log(USAGE);
} else {
  const outcome = { ifItFails: "Nothing was changed." };
  try {
    process.exitCode = (await run(options, outcome)) ? 0 : 1;
  } catch (error) {
    console.error(`\n${(error as Error).message}\n\n${outcome.ifItFails}`);
    process.exitCode = 1;
  }
}

/**
 * Runs the import, keeping `outcome` up to date with what to say if it fails.
 * Returns whether everything is imported and matches, or in a dry run whether
 * it would be.
 */
async function run({ archive: folder, extraction, database, documents, dryRun, yes }: Options, outcome: { ifItFails: string }): Promise<boolean> {
  const archive = folderArchive(folder, extraction);
  // From the start, so that what it works out still holds when it writes. A dry
  // run writes nothing, so it can be done beside the server. Where there's no
  // folder yet, there's nothing to share.
  let lock = dryRun || !existsSync(dirname(database)) ? undefined : lockStores(database);
  // Built in memory first, so that a problem with the archive changes nothing.
  const built = temporaryDatabase();
  try {
    console.log(`Reading ${folder} (extraction: ${extraction})…`);
    const record = await rebuildStructuredRecord(built, archive);
    const plan = await planDocuments(built, folderDocumentReader(documents), archive);
    const now = await recordNow(database, built);
    const clean = isClean(record) && documentsClean(plan);
    const changesVault = plan.write.length + plan.replace.length + plan.remove.length > 0;

    console.log(`\n${formatReport(record)}\n`);
    for (const store of [database, documents]) if (!existsSync(store)) console.log(`${store} isn't there yet.`);
    console.log(`The database ${database}: ${now.same ? "nothing to change" : `replaced whole\n${formatCounts(now.counts, await countRows(built))}`}\n`);
    console.log(`The vault ${documents}:\n${formatDocumentsPlan(plan)}\n`);

    if (dryRun) {
      console.log("Dry run: nothing was changed.");
      return clean;
    }
    if (now.same && !changesVault) {
      console.log("Nothing to change.");
      return clean;
    }
    if (!yes && !(await confirmed("Go ahead? [y/N] "))) {
      console.log("Nothing was changed.");
      return false;
    }

    outcome.ifItFails = "The database and the vault hold what they held before.";
    mkdirSync(dirname(database), { recursive: true });
    lock ??= lockStores(database);
    mkdirSync(documents, { recursive: true });
    const vault = folderDocumentStore(documents);
    // While it asked, an edit may have arrived. Better to notice before the database is replaced than after.
    await checkDocuments(vault, plan);
    if (!now.same) await rebuildDatabase(database, built);
    outcome.ifItFails = "The import stopped partway. Run it again: it does what's left.";
    console.log(`\n${formatDocumentsReport(await applyDocuments(vault, plan))}`);
    return clean;
  } finally {
    built.close();
    lock?.release();
  }
}

/** What the database file holds now: how many rows of each table, and whether it's the record in `built` already. */
async function recordNow(file: string, built: ClosableDatabase): Promise<{ counts: Map<string, number>; same: boolean }> {
  if (!existsSync(file)) return { counts: new Map(), same: false };
  let db: ClosableDatabase | undefined;
  try {
    db = readDatabase(file);
    return { counts: await countRows(db), same: await sameRecord(db, built) };
  } catch (error) {
    throw new Error(
      `The database ${file} couldn't be read: ${(error as Error).message}. ` +
        "If the server was cut off in the middle of a write, start it once and stop it again: that repairs the file.",
      { cause: error },
    );
  } finally {
    db?.close();
  }
}

/** Makes the database file hold the record in `built`: all of it, or if that fails, what it held before. */
async function rebuildDatabase(file: string, built: ClosableDatabase): Promise<void> {
  const db = openDatabase(file);
  try {
    await replaceRecord(db, built);
    // The report's counts are of the record in memory, so they only hold for the file if it has the same one.
    if (!(await sameRecord(db, built))) throw new Error(`The database ${file} doesn't hold what was written to it.`);
  } finally {
    db.close();
  }
}

/** Asks for a yes. No answer, as when nobody is there to give one, is a no. */
function confirmed(question: string): Promise<boolean> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout, terminal: false });
  return new Promise((done) => {
    terminal.once("close", () => done(false));
    terminal.question(question, (answer) => {
      done(/^y(es)?$/i.test(answer.trim()));
      terminal.close();
    });
  });
}

type Options = Exclude<ReturnType<typeof readOptions>, "help">;

/** The command line's options, or a usage message and exit code 2 if they're wrong. */
function readOptions() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        database: { type: "string" },
        documents: { type: "string" },
        extraction: { type: "string" },
        "dry-run": { type: "boolean" },
        yes: { type: "boolean" },
        help: { type: "boolean" },
      },
    });
    if (values.help) return "help";
    const { database, documents } = values;
    if (positionals.length !== 1) throw new Error("Give one archive.");
    // No defaults: the import replaces what they hold.
    if (!database || !documents) throw new Error("Give both --database and --documents.");
    if (values["dry-run"] && values.yes) throw new Error("Give --dry-run or --yes, not both.");
    const archive = resolve(positionals[0]!);
    return {
      archive,
      extraction: resolve(values.extraction ?? join(archive, "extraction")),
      database: resolve(database),
      documents: resolve(documents),
      dryRun: values["dry-run"] ?? false,
      yes: values.yes ?? false,
    };
  } catch (error) {
    console.error(`${(error as Error).message}\n\n${USAGE}`);
    process.exit(2);
  }
}
