// The proof that the fence holds, run under it by `coach fence`. It tries what
// the service must be able to do and what it must not, and exits 1 if anything
// comes out wrong. Everything it writes is a hidden, empty file, which the
// vault's sync skips, and is removed at once.
//
// It says how much else it can see, and never what: names in the vault are private.
import { closeSync, openSync, readdirSync, unlinkSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { readServiceConfig } from "./config.ts";

const PROBE = `.coach-fence-probe-${process.pid}`;

const configFile = process.execArgv.find((argument) => argument.startsWith("--env-file="))!.slice("--env-file=".length);
const config = readServiceConfig(configFile);
const home = homedir();
let holds = true;

expectAllowed("write in the documents folder", write(config.documents));
expectAllowed("write in the database's folder", write(config.databaseFolder));
expectRefused("write beside the documents folder", write(dirname(config.documents)));
expectRefused("write in the home directory", write(home));
expectRefused("write in the deployed copy", write(join(config.app, "current")));
expectRefused("change the configuration", open(config.file, "r+"));
expectRefused("see anything else beside the documents folder", see(dirname(config.documents)));
expectRefused("see anything else in the home directory", see(home));
expectRefused("open a Unix socket", await openUnixSocket());
console.log(holds ? "\nThe fence holds." : "\nTHE FENCE DOESN'T HOLD.");
process.exitCode = holds ? 0 : 1;

/** What stopped an attempt, or null if nothing did. */
type Refusal = string | null;

function expectAllowed(attempt: string, refusal: Refusal): void {
  report(refusal === null, attempt, refusal === null ? "allowed" : `refused (${refusal}), but it should work`);
}

function expectRefused(attempt: string, refusal: Refusal): void {
  report(refusal !== null, attempt, refusal === null ? "ALLOWED, but it should be refused" : `refused (${refusal})`);
}

function report(ok: boolean, attempt: string, outcome: string): void {
  holds &&= ok;
  console.log(`${ok ? "✓" : "✗"} ${attempt}: ${outcome}`);
}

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

/** Whether `folder` has anything in it but the way to the places the service is given. */
function see(folder: string): Refusal {
  const given = [config.app, config.file, config.databaseFolder, config.documents];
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
