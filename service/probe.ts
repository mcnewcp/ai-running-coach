// The proof that the fence holds, run under it by `coach fence`: the service's,
// or with the argument "backup" the nightly backup's. It tries what's run in
// that fence must be able to do and what it must not, and exits 1 if anything
// comes out wrong. Everything it writes is a hidden, empty file, which the
// vault's sync skips, and is removed at once.
//
// It says how much else it can see, and never what: names in the vault are private.
import { closeSync, openSync, readdirSync, unlinkSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { Attempts, type Refusal } from "./attempts.ts";
import { Problem, readServiceConfig } from "./config.ts";

const PROBE = `.coach-fence-probe-${process.pid}`;

const configFile = process.execArgv.find((argument) => argument.startsWith("--env-file="))!.slice("--env-file=".length);
const config = readServiceConfig(configFile);
const home = homedir();
const attempts = new Attempts();

const given = [config.app, config.file, config.databaseFolder, config.documents];
if (process.argv[2] === "backup") {
  if (!config.backup) throw new Problem("No backup is configured.");
  const { repository, passwordFile, restic } = config.backup;
  given.push(repository, passwordFile, restic);
  attempts.expectAllowed("write in the backup's repository", write(repository));
  attempts.expectAllowed("read the documents folder", read(config.documents));
  attempts.expectAllowed("read the database's folder", read(config.databaseFolder));
  attempts.expectRefused("write in the documents folder", write(config.documents));
  attempts.expectRefused("write in the database's folder", write(config.databaseFolder));
  attempts.expectRefused("write beside the backup's repository", write(dirname(repository)));
  attempts.expectRefused("see anything else beside the backup's repository", see(dirname(repository)));
} else {
  attempts.expectAllowed("write in the documents folder", write(config.documents));
  attempts.expectAllowed("write in the database's folder", write(config.databaseFolder));
}
attempts.expectRefused("write beside the documents folder", write(dirname(config.documents)));
attempts.expectRefused("write in the home directory", write(home));
attempts.expectRefused("write in the deployed copy", write(join(config.app, "current")));
attempts.expectRefused("change the configuration", open(config.file, "r+"));
attempts.expectRefused("see anything else beside the documents folder", see(dirname(config.documents)));
attempts.expectRefused("see anything else in the home directory", see(home));
attempts.expectRefused("open a Unix socket", await openUnixSocket());
process.exitCode = attempts.conclude();

function write(folder: string): Refusal {
  const file = join(folder, PROBE);
  const refusal = open(file, "wx");
  if (refusal === null) unlinkSync(file);
  return refusal;
}

function open(file: string, flags: string): Refusal {
  try {
    closeSync(openSync(file, flags, 0o600));
    return null;
  } catch (error) {
    return codeOf(error);
  }
}

function read(folder: string): Refusal {
  try {
    readdirSync(folder);
    return null;
  } catch (error) {
    return codeOf(error);
  }
}

/** Whether `folder` has anything in it but the way to the places the service is given. */
function see(folder: string): Refusal {
  let entries: string[];
  try {
    entries = readdirSync(folder);
  } catch (error) {
    return codeOf(error);
  }
  const others = entries.filter((name) => {
    const path = join(folder, name);
    return !given.some((place) => place === path || place.startsWith(`${path}/`));
  });
  return others.length === 0 ? "there's nothing else" : null;
}

/** Tries a socket that isn't there. Without a fence, that it isn't there is all that stops it. */
function openUnixSocket(): Promise<Refusal> {
  return new Promise((resolve) => {
    const socket = connect({ path: join("/tmp", PROBE) });
    socket.once("error", (error) => resolve(codeOf(error) === "ENOENT" ? null : codeOf(error)));
    socket.once("connect", () => resolve(null));
  });
}

function codeOf(error: unknown): string {
  return (error as NodeJS.ErrnoException).code ?? (error as Error).message;
}
