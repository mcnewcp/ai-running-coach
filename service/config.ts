// The home server's configuration file (service/coach.conf.example). The
// installed server reads the same file, with the same parser, for the settings
// src/config.ts names.
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { isIP } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { parseEnv } from "node:util";
import { type Address, endpointAt, readAddress } from "../src/address.ts";
import { BACKUP_STATE } from "../src/backup-state.ts";

export const DEFAULT_CONFIG_FILE = join(homedir(), ".config/ai-running-coach/coach.conf");

export type ServiceConfig = {
  /** The configuration file itself. */
  file: string;
  /** The user the service runs as. */
  user: string;
  /** The folder the server is deployed to. */
  app: string;
  /** The Node.js to deploy with it. */
  node: string;
  /** The Claude Code to put in the coach's VM, if there is one. */
  claude: string | undefined;
  /** The git repository to deploy from. */
  repository: string;
  database: string;
  /** The database's folder, which is all the service's own. */
  databaseFolder: string;
  documents: string;
  host: string;
  port: number;
  /** COACH_CLIENTS: who else but this machine the server is for. */
  clients: string[];
  /** The addresses that get through to the server besides loopback: COACH_CLIENTS, and the server's own. */
  allowed: string[];
  /** The unit that syncs the vault, if there is one. */
  syncService: string | undefined;
  /** The nightly backup, if there is one. */
  backup: BackupConfig | undefined;
};

export type BackupConfig = {
  /** Where the drive is mounted. */
  drive: string;
  /** The restic repository's folder, on the drive. */
  repository: string;
  passwordFile: string;
  restic: string;
  /** When it runs each night, HH:MM in the machine's time zone. */
  at: string;
  /** The backup's own folder, for its report and what it's about to store. */
  state: string;
};

/** A problem the runner can put right, told without a stack trace. */
export class Problem extends Error {}

/**
 * Reads the configuration, or fails saying what to put right. It's strict,
 * because a mistake here would widen the fence without anyone noticing.
 */
export function readServiceConfig(path: string): ServiceConfig {
  const file = resolve(path);
  let settings: NodeJS.Dict<string>;
  try {
    settings = parseEnv(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Problem(`The configuration file couldn't be read: ${(error as Error).message}. Start from service/coach.conf.example.`);
  }

  const required = (name: string): string => {
    const value = settings[name];
    if (!value) throw new Problem(`Set ${name} in ${file}.`);
    return value;
  };
  const absolute = (name: string): string => checkedPath(name, required(name));

  const user = required("COACH_USER");
  if (!/^[a-z_][a-z0-9_-]*$/.test(user)) throw new Problem("COACH_USER must be a user's name.");

  const syncService = settings.COACH_SYNC_SERVICE || undefined;
  if (syncService !== undefined && !/^[\w@.-]+\.service$/.test(syncService)) {
    throw new Problem("COACH_SYNC_SERVICE must be the name of a unit, ending in .service.");
  }

  const database = absolute("COACH_DATABASE");
  const config: ServiceConfig = {
    file: checkedPath("The configuration file", file),
    user,
    app: absolute("COACH_APP"),
    node: absolute("COACH_NODE"),
    claude: settings.COACH_CLAUDE ? absolute("COACH_CLAUDE") : undefined,
    repository: required("COACH_REPOSITORY"),
    database,
    databaseFolder: dirname(database),
    documents: absolute("COACH_DOCUMENTS"),
    ...listening(settings),
    syncService,
    backup: undefined,
  };
  // systemd follows a symlink when it binds a folder into the fence. The server
  // would then see an ordinary folder there, and couldn't refuse it itself.
  if (lstatSync(config.documents, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Problem(`COACH_DOCUMENTS (${config.documents}) is a symlink. It must be the folder itself.`);
  }
  checkApart(config, (path) => path);
  checkApart(config, realPath);
  const names = ["COACH_BACKUP_DRIVE", "COACH_BACKUP_REPOSITORY", "COACH_BACKUP_PASSWORD_FILE", "COACH_RESTIC", "COACH_BACKUP_AT"];
  if (names.some((name) => settings[name])) {
    config.backup = {
      drive: absolute("COACH_BACKUP_DRIVE"),
      repository: absolute("COACH_BACKUP_REPOSITORY"),
      passwordFile: absolute("COACH_BACKUP_PASSWORD_FILE"),
      restic: absolute("COACH_RESTIC"),
      at: settings.COACH_BACKUP_AT || "05:00",
      // Not a setting for the runner, because the units have it fixed. Tests use another.
      state: checkedPath("COACH_BACKUP_STATE", settings.COACH_BACKUP_STATE || BACKUP_STATE),
    };
    checkBackup(config, config.backup, (path) => path);
    checkBackup(config, config.backup, realPath);
  }
  return config;
}

/** Fails if the backup would go somewhere other than the drive, or into what it backs up, or its password would be in either. */
function checkBackup(config: ServiceConfig, backup: BackupConfig, at: (path: string) => string): void {
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(backup.at)) throw new Problem(`COACH_BACKUP_AT must be a time like 05:00, not "${backup.at}".`);
  const [drive, repository, password] = [at(backup.drive), at(backup.repository), at(backup.passwordFile)];
  if (drive === "/") throw new Problem("COACH_BACKUP_DRIVE can't be /: it's where another drive is mounted.");
  if (repository === drive || !isWithin(repository, drive)) {
    throw new Problem(`COACH_BACKUP_REPOSITORY (${repository}) must be a folder on the drive, in COACH_BACKUP_DRIVE (${drive}).`);
  }
  const served = placesOf(config, at);
  for (const [name, place] of served) {
    if (isWithin(repository, place) || isWithin(place, repository)) {
      throw new Problem(`COACH_BACKUP_REPOSITORY (${repository}) and ${name} (${place}) can't be in one another.`);
    }
  }
  for (const [name, place] of [...served, ["COACH_BACKUP_REPOSITORY", repository] as const]) {
    if (isWithin(password, place)) throw new Problem(`COACH_BACKUP_PASSWORD_FILE (${password}) can't be in ${name} (${place}).`);
  }
}

/** `value` as a path to put in a unit file. Fails if it isn't absolute, or systemd would read it as something else. */
export function checkedPath(name: string, value: string): string {
  if (!isAbsolute(value)) throw new Problem(`${name} must be a full path, starting with /, not "${value}".`);
  const special = /["'\\%$:\p{Cc}]/u.exec(value);
  if (special) throw new Problem(`${name} can't have ${JSON.stringify(special[0])} in it: systemd gives it a meaning.`);
  return resolve(value);
}

/** Where the server listens and for whom. There's no sign-in, so never for everyone. */
function listening(settings: NodeJS.Dict<string>): Address & { clients: string[]; allowed: string[] } {
  let address: Address;
  try {
    address = readAddress(settings);
  } catch (error) {
    throw new Problem((error as Error).message);
  }
  const { host, port } = address;
  if (port === 0) throw new Problem("COACH_PORT can't be 0: that's a different port at every start.");
  if (host !== "localhost" && !isIP(host)) throw new Problem(`COACH_HOST must be an IP address or localhost, not "${host}".`);
  const refuseZone = (name: string, address: string) => {
    if (address.includes("%")) throw new Problem(`${name} can't have a % in it, as ${address} does: systemd gives it a meaning.`);
  };
  refuseZone("COACH_HOST", host);
  // As a URL writes it: every way to write "every IPv6 address" becomes [::].
  const { hostname } = endpointAt(address);
  if (["0.0.0.0", "[::]", "[::ffff:0:0]"].includes(hostname)) {
    throw new Problem("COACH_HOST can't be every address: there's no sign-in, so name the one the coach reaches.");
  }
  const clients = (settings.COACH_CLIENTS ?? "").split(/[\s,]+/).filter((client) => client !== "");
  for (const client of clients) {
    refuseZone("COACH_CLIENTS", client);
    const [address, prefix, ...rest] = client.split("/");
    const family = isIP(address!);
    const isRange = prefix === undefined || (/^\d+$/.test(prefix) && Number(prefix) >= 8 && Number(prefix) <= (family === 6 ? 128 : 32));
    if (!family || !isRange || rest.length > 0) {
      throw new Problem(`COACH_CLIENTS must be IP addresses, or ranges no wider than /8, not "${client}".`);
    }
  }
  const isLoopback = hostname === "localhost" || hostname.startsWith("127.") || hostname === "[::1]";
  if (!isLoopback && clients.length === 0) {
    throw new Problem(`COACH_HOST is ${host}, which only this machine could reach. Name who else may in COACH_CLIENTS.`);
  }
  // A connection from this machine to an address that isn't loopback comes from that address.
  return { host, port, clients, allowed: isLoopback ? clients : [host, ...clients] };
}

/** The places the service is given, each with the setting it comes from. `at` says which path to go by. */
export const placesOf = (config: ServiceConfig, at: (path: string) => string): [name: string, place: string][] => [
  ["COACH_DATABASE's folder", at(config.databaseFolder)],
  ["COACH_DOCUMENTS", at(config.documents)],
  ["COACH_APP", at(config.app)],
];

/** Whether `path` is `folder` or in it. */
export const isWithin = (path: string, folder: string) => path === folder || path.startsWith(folder === "/" ? "/" : `${folder}/`);

/** Where `path` is once every symlink on the way is followed. What isn't there yet is where it would be created. */
export function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch (error) {
    const { code, message } = error as NodeJS.ErrnoException;
    if (code !== "ENOENT") throw new Problem(`Where ${path} really is couldn't be checked: ${message}.`);
    return join(realPath(dirname(path)), basename(path));
  }
}

/**
 * Fails if the places the service sees overlap, or one of them is so wide that
 * it shows the home directory. `at` says which path to go by: the one that's
 * written, or the one it really leads to.
 */
function checkApart(config: ServiceConfig, at: (path: string) => string): void {
  const places = placesOf(config, at);
  const file = at(config.file);
  const home = at(resolve(homedir()));
  for (const [name, place] of places) {
    if (isWithin(home, place)) throw new Problem(`${name} is ${place}, which would show the service the whole home directory. Give it a folder of its own.`);
  }
  for (const [name, place] of places) {
    if (isWithin(file, place)) throw new Problem(`The configuration file can't be in ${name} (${place}).`);
    for (const [other, otherPlace] of places) {
      if (name !== other && isWithin(place, otherPlace)) throw new Problem(`${name} (${place}) can't be in ${other} (${otherPlace}).`);
    }
  }
}
