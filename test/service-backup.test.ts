// The nightly backup end to end, with the real restic: `coach backup` stores a
// synthetic Athlete Record in a scratch repository, and `coach restore` brings
// it back. systemd's part, the fence and the timer, is only proven on the
// runner's machine (docs/home-server.md).
//
// The drive is /dev/shm, the one place on any Linux that's sure to be a mount
// of its own.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { offSeason } from "./fixtures";
import { type HomeServer, homeServer, type Outcome } from "./home-server";
import { callTool, connect, obsidian, resetDatabase, resetDocuments, storage, url } from "./mcp";
import { temporaryFolder } from "./temporary-folder";

const RESTIC = spawnSync("sh", ["-c", "command -v restic"], { encoding: "utf8" }).stdout.trim();
if (!RESTIC && process.env.CI) throw new Error("These tests need restic, and CI must run them.");
const hasBwrap = spawnSync("bwrap", ["--dev-bind", "/", "/", "true"]).status === 0;

const DRIVE = "/dev/shm";
const PASSWORD = "synthetic password\n";

/** An empty repository to copy, because making one takes restic seconds. */
let emptyRepository: string;
beforeAll(() => {
  if (!RESTIC) return;
  const folder = mkdtempSync(join(tmpdir(), "ai-running-coach-repository-"));
  writeFileSync(join(folder, "password"), PASSWORD);
  emptyRepository = join(folder, "repository");
  const { status, stderr } = spawnSync(RESTIC, ["init", "--no-cache", "--repo", emptyRepository, "--password-file", join(folder, "password")], { encoding: "utf8" });
  if (status !== 0) throw new Error(stderr);
  return () => rmSync(folder, { recursive: true });
});

type Backup = {
  server: HomeServer;
  /** The scratch repository on the "drive". */
  repository: string;
  state: string;
  configure(settings?: Record<string, string>): void;
  restic(...args: string[]): string;
  /** When each snapshot in the repository was made, oldest first. */
  snapshots(): string[];
};

/** A home server whose stores are this file's, with a backup set up as the runner sets it up. */
function withBackup(): Backup {
  const server = homeServer();
  const onDrive = mkdtempSync(join(DRIVE, "ai-running-coach-backup-"));
  onTestFinished(() => rmSync(onDrive, { recursive: true, force: true }));
  const repository = join(onDrive, "repository");
  const state = join(server.folder, "state");
  mkdirSync(state);
  writeFileSync(server.backup.COACH_BACKUP_PASSWORD_FILE, PASSWORD, { mode: 0o600 });
  const restic = (...args: string[]) => {
    const env = { PATH: process.env.PATH, RESTIC_REPOSITORY: repository, RESTIC_PASSWORD_FILE: server.backup.COACH_BACKUP_PASSWORD_FILE };
    const { status, stdout, stderr } = spawnSync(RESTIC, ["--no-cache", ...args], { encoding: "utf8", env });
    if (status !== 0) throw new Error(stderr);
    return stdout;
  };
  const configure = (settings: Record<string, string> = {}) =>
    server.configure({
      COACH_DATABASE: storage.database,
      COACH_DOCUMENTS: storage.documents,
      COACH_PORT: url.port,
      ...server.backup,
      COACH_BACKUP_DRIVE: DRIVE,
      COACH_BACKUP_REPOSITORY: repository,
      COACH_RESTIC: RESTIC || server.backup.COACH_RESTIC,
      COACH_BACKUP_STATE: state,
      ...settings,
    });
  configure();
  if (RESTIC) cpSync(emptyRepository, repository, { recursive: true });
  const snapshots = () => (JSON.parse(restic("snapshots", "--json")) as { time: string }[]).map(({ time }) => time).sort();
  return { server, repository, state, configure, restic, snapshots };
}

async function succeeds(outcome: Promise<Outcome>): Promise<string> {
  const { code, output } = await outcome;
  expect(output).not.toBe("");
  expect(code, output).toBe(0);
  return output;
}

async function fails(outcome: Promise<Outcome>): Promise<string> {
  const { code, output } = await outcome;
  expect(code, output).toBe(1);
  return output;
}

/** What the coach is told about the backup at the start of a session, by a server with this configuration. */
async function warning({ server }: Backup): Promise<unknown> {
  const child = spawn(process.execPath, [`--env-file=${server.configFile}`, "--import", "tsx", "src/main.ts"], {
    cwd: join(import.meta.dirname, ".."),
    // Its own stores and port: the environment goes before the file.
    env: { PATH: process.env.PATH, COACH_DATABASE: join(temporaryFolder("other"), "record.sqlite"), COACH_PORT: "0" },
    stdio: ["ignore", "pipe", "inherit"],
  });
  try {
    let output = "";
    for await (const chunk of child.stdout) {
      output += String(chunk);
      const endpoint = /http:\/\/\S+/.exec(output)?.[0];
      if (endpoint) return (await callTool(await connect(new URL(endpoint)), "get_coaching_context", { timezone: "America/Chicago" })).backupWarning;
    }
    throw new Error(`The server didn't start: ${output}`);
  } finally {
    child.kill("SIGKILL");
  }
}

beforeEach(async () => {
  await resetDatabase();
  resetDocuments();
  const client = await connect();
  await callTool(client, "upsert_program", offSeason);
  await callTool(client, "add_shoe", { id: "trainer-blue" });
  await callTool(client, "log_run", { date: "2026-11-17", distance: 5, shoe: "trainer-blue" });
  await callTool(client, "log_run", { date: "2026-11-18", distance: 3 });
  await callTool(client, "write_document", { path: "Races/synthetic.md", content: "# Synthetic\n", create_only: true });
  obsidian.save("Resources/attachment.txt", "synthetic");
});

describe.skipIf(!RESTIC)("coach backup and coach restore (skipped without restic)", { timeout: 60_000 }, () => {
  it("back up the stores while they're in use, and restore them with the same counts", async () => {
    const backup = withBackup();
    const { server, state } = backup;
    // Another process is in the middle of a write too big for its memory, so part of it is
    // already in the database file. A copy of the live file would have that part.
    const writer = new DatabaseSync(storage.database);
    onTestFinished(() => writer.close());
    writer.exec("PRAGMA cache_size = 5; BEGIN");
    const add = writer.prepare("INSERT INTO shoes (id, status, warn_at_miles, notes) VALUES (?, 'active', 400, ?)");
    for (let i = 0; i < 300; i++) add.run(`synthetic-${i}`, "synthetic ".repeat(50));
    const backingUp = server.coach(["backup"]);
    // Until it's at the database, and a moment more for it to find that it has to wait.
    const copy = join(state, "copy/record.sqlite");
    await vi.waitFor(() => expect(existsSync(copy)).toBe(true), { timeout: 20_000, interval: 20 });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(statSync(copy).size).toBe(0);
    writer.exec("COMMIT");
    await succeeds(backingUp);
    // Nothing of the record stays behind.
    expect(readdirSync(state)).toEqual(["status.json"]);

    const scratch = join(server.folder, "scratch");
    const output = await succeeds(server.coach(["restore", scratch]));
    expect(output).toMatch(/✓ runs +2 +2/);
    expect(output).toMatch(/✓ shoes +301 +301/);
    expect(output).toMatch(/✓ documents +1 +1/);
    expect(output).not.toContain("✗");
    expect(readFileSync(join(scratch, "documents/Races/synthetic.md"), "utf8")).toBe("# Synthetic\n");
    // What isn't a document is in the folder too, so it's backed up with it.
    expect(readFileSync(join(scratch, "documents/Resources/attachment.txt"), "utf8")).toBe("synthetic");
  });

  it("say when the restored copy isn't what the service has now", async () => {
    const { server } = withBackup();
    await succeeds(server.coach(["backup"]));
    const client = await connect();
    await callTool(client, "log_run", { date: "2026-11-19", distance: 4 });
    await callTool(client, "write_document", { path: "Races/later.md", content: "# Later\n", create_only: true });
    const output = await fails(server.coach(["restore", join(server.folder, "scratch")]));
    expect(output).toMatch(/✗ runs +2 +3/);
    expect(output).toMatch(/✗ documents +1 +2/);
    expect(output).toMatch(/✓ shoes +1 +1/);
  });

  it("restore without a service to compare with, as on a new machine, and say so", async () => {
    const { server, configure } = withBackup();
    await succeeds(server.coach(["backup"]));
    configure({ COACH_PORT: "1" });
    const output = await fails(server.coach(["restore", join(server.folder, "scratch")]));
    expect(output).toMatch(/runs +2/);
    expect(output).toMatch(/nothing to compare/i);
    expect(existsSync(join(server.folder, "scratch/record.sqlite"))).toBe(true);
  });

  it("restore only into a folder with nothing in it, and never into the real ones", async () => {
    const { server } = withBackup();
    await succeeds(server.coach(["backup"]));
    expect(await fails(server.coach(["restore", storage.documents]))).toMatch(/COACH_DOCUMENTS/);
    expect(await fails(server.coach(["restore", join(storage.documents, "scratch")]))).toMatch(/COACH_DOCUMENTS/);
    expect(await fails(server.coach(["restore", server.vault]))).toMatch(/isn't empty/);
    expect(existsSync(join(storage.documents, "scratch"))).toBe(false);
  });

  it("restore the snapshot that's named, but only one of the backup's own", async () => {
    const { server, restic, snapshots } = withBackup();
    await succeeds(server.coach(["backup"]));
    const idOf = (tag: string) => (JSON.parse(restic("snapshots", "--json", "--tag", tag)) as { short_id: string }[])[0]!.short_id;
    // Newer, and with the same two names in it, but someone else's.
    const other = join(server.folder, "other");
    mkdirSync(join(other, "documents"), { recursive: true });
    writeFileSync(join(other, "record.sqlite"), "not the record");
    restic("backup", "--quiet", "--tag", "other", other);
    expect(snapshots()).toHaveLength(2);

    const scratch = join(server.folder, "scratch");
    expect(await fails(server.coach(["restore", scratch, "--snapshot", idOf("other")]))).toMatch(/isn't one of the backup's own/);
    expect(await fails(server.coach(["restore", scratch, "--snapshot", "deadbeef"]))).toMatch(/no snapshot deadbeef/);
    expect(existsSync(scratch)).toBe(false);
    expect(await succeeds(server.coach(["restore", scratch, "--snapshot", idOf("ai-running-coach")]))).toMatch(/Every count matches/);
  });

  it("keep 14 daily snapshots", async () => {
    const { server, restic, snapshots, repository } = withBackup();
    const note = join(server.folder, "old.md");
    writeFileSync(note, "synthetic");
    const made = (time: string) => restic("backup", "--quiet", "--tag", "ai-running-coach", "--time", `2026-01-${time}:00:00`, note);
    // One a day for 16 days, long before today, and a second one on two of them.
    for (let day = 1; day <= 16; day++) made(`${String(day).padStart(2, "0")} 05`);
    for (const time of ["03 06", "05 06"]) made(time);
    // One that isn't the backup's own: made by hand, so it's the runner's to remove.
    restic("backup", "--quiet", "--time", "2026-01-01 12:00:00", note);
    expect(snapshots()).toHaveLength(19);
    await succeeds(server.coach(["backup"]));
    const days = snapshots().map((time) => time.slice(0, 13));
    // That one, 13 of the old days and today.
    expect(days).toHaveLength(15);
    expect(days.slice(0, 4)).toEqual(["2026-01-01T12", "2026-01-04T05", "2026-01-05T06", "2026-01-06T05"]);
    expect(existsSync(join(repository, "config"))).toBe(true);
  });

  it("don't back up to a drive that isn't mounted, even if the repository's folder is there", async () => {
    const backup = withBackup();
    const { server, configure, repository } = backup;
    // What's at the mount point without the drive: a folder on the machine's own disk.
    const drive = join(server.folder, "drive");
    mkdirSync(join(drive, "coach"), { recursive: true });
    configure({ COACH_BACKUP_DRIVE: drive, COACH_BACKUP_REPOSITORY: join(drive, "coach") });
    expect(await fails(server.coach(["backup"]))).toMatch(/drive isn't mounted/);
    expect(readdirSync(join(drive, "coach"))).toEqual([]);
    expect(existsSync(repository)).toBe(true);
  });

  it.skipIf(!hasBwrap)("don't mistake a folder on the machine's own disk for the drive, bound into the fence as the drive's would be (skipped without bwrap)", async () => {
    const { server, configure, state } = withBackup();
    // On the same file system as the database.
    const folder = temporaryFolder("root-disk");
    const target = temporaryFolder("mount-point");
    configure({ COACH_BACKUP_DRIVE: target, COACH_BACKUP_REPOSITORY: join(target, "coach") });
    const bwrap = ["bwrap", "--dev-bind", "/", "/", "--tmpfs", target, "--bind", folder, join(target, "coach"), "--die-with-parent"];
    const outcome = server.coach(["backup"], [...bwrap, process.execPath, join(import.meta.dirname, "../service/cli.ts")]);
    expect(await fails(outcome)).toMatch(/drive isn't mounted/);
    expect(readdirSync(folder)).toEqual([]);
    expect(readdirSync(state)).toEqual(["status.json"]);
  });

  it("don't use a password others on the machine can read", async () => {
    const { server, snapshots } = withBackup();
    spawnSync("chmod", ["0644", server.backup.COACH_BACKUP_PASSWORD_FILE]);
    expect(await fails(server.coach(["backup"]))).toMatch(/chmod 0600/);
    expect(snapshots()).toEqual([]);
  });

  it("fail when restic does, without leaving a copy of the record behind", async () => {
    const { server, state } = withBackup();
    writeFileSync(server.backup.COACH_BACKUP_PASSWORD_FILE, "another password\n");
    expect(await fails(server.coach(["backup"]))).toMatch(/restic/);
    expect(readdirSync(state)).toEqual(["status.json"]);
  });

  it("fail when a store isn't there", async () => {
    const { server, configure, snapshots } = withBackup();
    configure({ COACH_DATABASE: join(server.databaseFolder, "nothing.sqlite") });
    await fails(server.coach(["backup"]));
    configure({ COACH_DOCUMENTS: join(server.vault, "Nothing") });
    await fails(server.coach(["backup"]));
    expect(snapshots()).toEqual([]);
    // Opening it didn't create it.
    expect(readdirSync(server.databaseFolder)).toEqual([]);
  });

  it("have the coach told that a backup failed, until one works again", async () => {
    const backup = withBackup();
    const { server, configure } = backup;
    expect(await warning(backup)).toMatch(/never|no nightly backup/i);
    await succeeds(server.coach(["backup"]));
    expect(await warning(backup)).toBeNull();

    configure({ COACH_BACKUP_PASSWORD_FILE: join(server.home, "nothing") });
    await fails(server.coach(["backup"]));
    const told = await warning(backup);
    expect(told).toMatch(/failed.*last good one/i);
    // The coach passes it on, so it says nothing about the machine.
    expect(told).not.toContain(server.folder);

    configure();
    await succeeds(server.coach(["backup"]));
    expect(await warning(backup)).toBeNull();
  });
});

describe("what the coach is told about the backups", () => {
  const ago = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  // Each report is made in its own test: this list is made before the file's first test runs, which can be minutes earlier.
  it.each([
    ["says nothing about a backup from last night", () => ({ started: ago(20), finished: ago(20), lastSuccess: ago(20) }), /^null$/],
    ["is told when no backup has run for two nights", () => ({ started: ago(50), finished: ago(50), lastSuccess: ago(50) }), /hasn't run.*2 days ago/],
    ["is told when a backup was cut off", () => ({ started: ago(3), finished: null, lastSuccess: ago(27) }), /failed.*27 hours ago/],
    // The unit stops it after 30 minutes (test/service-backup-unit.test.ts).
    ["is told when a backup has run for longer than it can", () => ({ started: ago(31 / 60), finished: null, lastSuccess: ago(24) }), /failed.*24 hours ago/],
    ["says nothing while a backup runs", () => ({ started: ago(29 / 60), finished: null, lastSuccess: ago(24) }), /^null$/],
  ])("%s", async (_, report, expected) => {
    const backup = withBackup();
    writeFileSync(join(backup.state, "status.json"), JSON.stringify({ problem: null, ...report() }));
    expect(String(await warning(backup))).toMatch(expected);
  });

  it("is told when their report can't be read", async () => {
    const backup = withBackup();
    writeFileSync(join(backup.state, "status.json"), "{");
    expect(await warning(backup)).toMatch(/can't be read/);
  });

  it("is told nothing when no backup is configured", async () => {
    const context = await callTool(await connect(), "get_coaching_context", { timezone: "America/Chicago" });
    expect(context.backupWarning).toBeNull();
  });
});

it("coach backup and coach restore say so when no backup is configured", async () => {
  const server = homeServer();
  expect(await fails(server.coach(["backup"]))).toMatch(/COACH_BACKUP_REPOSITORY/);
  expect(await fails(server.coach(["restore", join(server.folder, "scratch")]))).toMatch(/COACH_BACKUP_REPOSITORY/);
});

