// The deployed copies of the server, in COACH_APP:
//
//   releases/<when>-<commit>/   a copy: the code, its dependencies and its own Node.js
//   current -> releases/…       the one the service runs
//   previous -> releases/…      the one the service ran before it, for going back
//   repository.git/             what the copies are made from
//   coach                       this command, from the current copy
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  constants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { Problem, type ServiceConfig } from "./config.ts";
import { missingApp } from "./unit.ts";
import { UNIT, unitState } from "./systemd.ts";

/** What a copy was made from, kept in the copy. */
type Origin = { ref: string; commit: string; node: string };
const ORIGIN = "release.json";

export type Release = Origin & {
  /** The copy's folder. */
  folder: string;
  /** When it was put in this place, as the current copy or the previous one. */
  since: Date;
};

/** What a copy was made from, for a message. */
export const describe = ({ ref, commit }: Pick<Origin, "ref" | "commit">) => `${ref} (${commit.slice(0, 12)})`;

/** The copy that's `current` or `previous`, or null if there's none. */
export function release(app: string, place: "current" | "previous"): Release | null {
  const link = join(app, place);
  const since = lstatSync(link, { throwIfNoEntry: false })?.mtime;
  if (!since || !existsSync(join(link, ORIGIN))) return null;
  const origin = JSON.parse(readFileSync(join(link, ORIGIN), "utf8")) as Origin;
  return { ...origin, folder: join(app, readlinkSync(link)), since };
}

/**
 * Makes a copy of the server at `ref` and makes it the current one. Until the
 * copy is complete nothing else changes. Returns false if that commit was
 * already the current copy.
 */
export function deploy({ app, repository, node }: ServiceConfig, ref: string): boolean {
  const mirror = join(app, "repository.git");
  if (!existsSync(mirror)) run("git", ["init", "--quiet", "--bare", mirror]);
  run("git", ["-C", mirror, "fetch", "--quiet", "--force", "--prune", "--no-auto-maintenance", "--", repository, "+refs/heads/*:refs/heads/*", "+refs/tags/*:refs/tags/*"]);
  const commit = output("git", ["-C", mirror, "rev-parse", "--verify", "--quiet", "--end-of-options", `${ref}^{commit}`]);
  if (!commit) throw new Problem(`There's no branch, tag or commit "${ref}" in ${repository}.`);

  const version = output(node, ["--version"]);
  if (!version) throw new Problem(`COACH_NODE (${node}) couldn't be run.`);
  const current = release(app, "current");
  if (current?.commit === commit && current.node === version) return false;

  let before: string | undefined;
  const when = new Date().toISOString().replace(/\.\d+Z$/, "Z").replaceAll(":", "");
  const folder = join(app, "releases", `${when}-${commit.slice(0, 12)}`);
  mkdirSync(folder, { recursive: true });
  try {
    const archive = `${folder}.tar`;
    try {
      run("git", ["-C", mirror, "archive", "--output", archive, commit]);
      run("tar", ["--extract", "--file", archive, "--directory", folder]);
    } finally {
      rmSync(archive, { force: true });
    }
    if (!existsSync(join(folder, "service", UNIT))) throw new Problem(`${ref} is from before the server could be installed, so it can't run as a service.`);
    // No package's install script runs: that would be outside the fence, with
    // the whole home directory in reach. The server needs none of them.
    run(join(dirname(node), "npm"), ["ci", "--omit=dev", "--ignore-scripts", "--engine-strict", "--no-audit", "--no-fund"], {
      cwd: folder,
      env: { ...withoutNpm(process.env), PATH: `${dirname(node)}:${process.env.PATH}` },
    });
    copyFileSync(node, join(folder, "node"), constants.COPYFILE_FICLONE);
    chmodSync(join(folder, "node"), 0o755);
    const origin: Origin = { ref, commit, node: version };
    writeFileSync(join(folder, ORIGIN), `${JSON.stringify(origin, null, 2)}\n`);
    // Only now, because the service may have been restarted meanwhile.
    before = runningCopy(app) ?? current?.folder;
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }

  if (before) point(app, "previous", before);
  point(app, "current", folder);
  writeCommand(app);
  removeOlder(app);
  return true;
}

/**
 * The folder of the copy the service is running, or null if it's running none.
 * It isn't always the current one: that's what the service runs from its next
 * start. Fails if it can't be told, since a deploy could then remove it.
 */
function runningCopy(app: string): string | null {
  const { MainPID: pid } = unitState(UNIT, "MainPID");
  if (!Number(pid)) return null;
  let folder: string;
  try {
    // The unit starts the server in the copy's folder.
    folder = join(app, "releases", basename(readlinkSync(`/proc/${pid}/cwd`)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new Problem(
      `The service is running, but which copy couldn't be told: ${(error as Error).message}. ` +
        `Nothing was deployed. Stop it first: sudo systemctl stop ${UNIT}`,
    );
  }
  return existsSync(folder) ? folder : null;
}

/** Swaps the current copy and the previous one. */
export function rollback(app: string): void {
  const [current, previous] = [release(app, "current"), release(app, "previous")];
  if (!current || !previous) throw new Problem("There's no previous copy to go back to.");
  point(app, "current", previous.folder);
  point(app, "previous", current.folder);
}

/** Fails if there's no folder to deploy to. */
export function checkApp(config: ServiceConfig): void {
  if (!existsSync(config.app)) throw new Problem(missingApp(config));
}

/** Points `place` at the copy in `folder`, in one step. */
function point(app: string, place: "current" | "previous", folder: string): void {
  const link = join(app, place);
  rmSync(`${link}.new`, { force: true });
  symlinkSync(join("releases", basename(folder)), `${link}.new`);
  renameSync(`${link}.new`, link);
}

/** Removes every copy but the current one and the previous one, and what a deploy that was cut off left. */
function removeOlder(app: string): void {
  const kept = [release(app, "current"), release(app, "previous")].map((kept) => kept && basename(kept.folder));
  for (const name of readdirSync(join(app, "releases"))) {
    if (!kept.includes(name)) rmSync(join(app, "releases", name), { recursive: true, force: true });
  }
}

/** Writes the `coach` command, which runs whichever copy is current. */
function writeCommand(app: string): void {
  const file = join(app, "coach");
  writeFileSync(file, `#!/bin/sh\n# Written by \`coach deploy\`.\nexec '${app}/current/node' '${app}/current/service/cli.ts' "$@"\n`);
  chmodSync(file, 0o755);
}

/** The environment without what npm passes on to a script it runs, which would misdirect another npm. */
const withoutNpm = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([name]) => !/^npm_/i.test(name)));

/** Runs a command, showing what it says. Fails if it does. */
function run(command: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): void {
  const { error, status } = spawnSync(command, args, { ...options, stdio: ["ignore", "inherit", "inherit"] });
  if (error || status !== 0) throw new Problem(`This failed${error ? ` (${error.message})` : ""}: ${basename(command)} ${args.join(" ")}`);
}

/** What a command prints, or null if it fails. */
function output(command: string, args: string[]): string | null {
  const { error, status, stdout } = spawnSync(command, args, { encoding: "utf8" });
  return error || status !== 0 ? null : stdout.trim();
}
