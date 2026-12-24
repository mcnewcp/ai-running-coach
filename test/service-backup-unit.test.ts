// The nightly backup's units, rendered from a configuration file, and what
// `coach` makes of the settings they come from.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { homeServer, type HomeServer } from "./home-server";
import { values } from "./unit-file";

const SERVICE = "ai-running-coach-backup.service";
const TIMER = "ai-running-coach-backup.timer";
const SERVER = "ai-running-coach.service";

const rendered = (server: HomeServer, name: string) => readFileSync(join(server.app, name), "utf8");

/** A home server with a backup configured, and its units rendered. */
async function withBackup(settings: Record<string, string> = {}): Promise<HomeServer> {
  const server = homeServer();
  server.configure({ ...server.backup, ...settings });
  const { code, output } = await server.coach(["unit"]);
  expect(output).toContain(TIMER);
  expect(code).toBe(0);
  return server;
}

/** Installs what was rendered, as the runner does. */
function install(server: HomeServer, name: string): void {
  const file = join(server.folder, `installed-${name}`);
  copyFileSync(join(server.app, name), file);
  server.systemd(name, { LoadState: "loaded", FragmentPath: file });
}

describe("coach unit, for the backup", () => {
  it("renders nothing for a backup the configuration doesn't have", async () => {
    const server = homeServer();
    const { output } = await server.coach(["unit"]);
    expect(output).not.toContain("backup");
    expect(existsSync(join(server.app, SERVICE))).toBe(false);
  });

  it("reads the stores and writes only the repository", async () => {
    const server = await withBackup({ COACH_USER: "robin" });
    const unit = rendered(server, SERVICE);
    expect(unit).not.toMatch(/@[A-Z]+@/);
    expect(values(unit, "User")).toEqual(["robin"]);
    expect(values(unit, "ExecStart")).toEqual([`"${server.app}/current/node" service/cli.ts backup --config "${server.configFile}"`]);
    expect(values(unit, "BindPaths")).toEqual([`"-/mnt/drive/coach"`]);
    expect(values(unit, "BindReadOnlyPaths")).toEqual([
      `"${server.app}" "${server.configFile}"`,
      `"-/usr/bin/restic" "-${server.home}/restic.password" "-${server.databaseFolder}" "-${server.documents}"`,
    ]);
    expect(values(unit, "ProtectHome")).toEqual(["tmpfs"]);
    expect(values(unit, "TemporaryFileSystem")).toEqual(["/mnt:ro /media:ro /srv:ro"]);
    expect(values(unit, "ProtectSystem")).toEqual(["strict"]);
    expect(values(unit, "PrivateNetwork")).toEqual(["yes"]);
  });

  it("has every line of the service's fence but the ones about places and the network", async () => {
    const server = await withBackup();
    const fence = (name: string) => rendered(server, name).split("\n# From here on it's the fence")[1]!.split("[Install]")[0]!.split("\n").filter((line) => /^\w+=/.test(line));
    const its = fence(SERVICE);
    const shared = fence(SERVER).filter((line) => !/^(BindPaths|BindReadOnlyPaths|IPAddressDeny|IPAddressAllow)=/.test(line));
    expect(shared).toContain("NoNewPrivileges=yes");
    expect(shared.filter((line) => !its.includes(line))).toEqual([]);
  });

  it("checks outside the fence, before every backup, that the documents folder isn't a symlink", async () => {
    const server = await withBackup();
    // The + is what puts it outside the fence, where systemd hasn't followed the symlink yet.
    const [check, ...others] = values(rendered(server, SERVICE), "ExecStartPre");
    expect(others).toEqual([]);
    expect(check).toMatch(/^\+\//);
    // What it runs, with systemd's quoting, which a shell reads the same way here.
    const passes = () => spawnSync("sh", ["-c", check!.slice(1)]).status === 0;
    expect(passes()).toBe(true);
    renameSync(server.documents, join(server.vault, "Elsewhere"));
    // A folder that's missing is for the backup itself to report.
    expect(passes()).toBe(true);
    symlinkSync("Elsewhere", server.documents);
    expect(passes()).toBe(false);
  });

  it("is stopped after 30 minutes, from when it counts as cut off", async () => {
    // What the coach is told then is in test/service-backup.test.ts.
    expect(values(rendered(await withBackup(), SERVICE), "TimeoutStartSec")).toEqual(["30min"]);
  });

  it("starts every night at the configured time, and after a night the machine was off", async () => {
    const timer = rendered(await withBackup(), TIMER);
    expect(values(timer, "OnCalendar")).toEqual(["*-*-* 05:00:00"]);
    expect(values(timer, "Persistent")).toEqual(["true"]);
    expect(values(rendered(await withBackup({ COACH_BACKUP_AT: "22:45" }), TIMER), "OnCalendar")).toEqual(["*-*-* 22:45:00"]);
  });

  it("says how to install the units, until the installed ones are the same", async () => {
    const server = await withBackup();
    const { output } = await server.coach(["unit"]);
    expect(output).toContain(`sudo install -m 0644 '${server.app}/${SERVICE}' /etc/systemd/system/${SERVICE}`);
    expect(output).toContain(`sudo install -m 0644 '${server.app}/${TIMER}' /etc/systemd/system/${TIMER}`);
    expect(output).toContain(`sudo systemctl enable --now ${TIMER}`);

    for (const name of [SERVER, SERVICE, TIMER]) install(server, name);
    expect((await server.coach(["unit"])).output).not.toContain("backup");

    server.configure({ ...server.backup, COACH_BACKUP_AT: "22:45" });
    const changed = (await server.coach(["unit"])).output;
    expect(changed).toContain(`/etc/systemd/system/${TIMER}`);
    expect(changed).not.toContain(`/etc/systemd/system/${SERVICE}`);
    expect(changed).toContain(`sudo systemctl restart ${TIMER}`);
  });

  it("says how to remove the units once the configuration has no backup, or the job would fail every night", async () => {
    const server = await withBackup();
    for (const name of [SERVER, SERVICE, TIMER]) install(server, name);
    server.configure({});
    const { code, output } = await server.coach(["unit"]);
    const commands = [
      "sudo systemctl restart ai-running-coach.service",
      `sudo systemctl disable --now ${TIMER}`,
      `sudo rm /etc/systemd/system/${SERVICE} /etc/systemd/system/${TIMER}`,
      "sudo systemctl daemon-reload",
    ];
    expect(output).toContain(commands.map((command) => `  ${command}\n`).join(""));
    expect(code).toBe(0);

    // With only the job installed there's no timer to turn off.
    server.systemd(TIMER, { LoadState: "not-found" });
    const { output: second } = await server.coach(["unit"]);
    expect(second).toContain(`sudo rm /etc/systemd/system/${SERVICE}\n`);
    expect(second).not.toContain("disable");
  });

  it("renders units systemd accepts", async () => {
    const server = await withBackup();
    // systemd checks that what a unit runs is there.
    writeFileSync(join(server.folder, "true"), "");
    const files = [SERVICE, TIMER].map((name) => join(server.app, name));
    writeFileSync(files[0]!, readFileSync(files[0]!, "utf8").replace(/^ExecStart=.*$/m, "ExecStart=/usr/bin/true"));
    const { error, status, stderr } = spawnSync("systemd-analyze", ["verify", "--man=no", ...files], { encoding: "utf8" });
    if (error) return; // No systemd here.
    // WantsMountsFor= is newer than the oldest systemd this supports, which skips it.
    const complaints = stderr.split("\n").filter((line) => line.includes("ai-running-coach-backup") && !line.includes("WantsMountsFor"));
    expect(complaints).toEqual([]);
    expect(status).toBe(0);
  });

  const refused: [string, (server: HomeServer) => Record<string, string | undefined>, RegExp][] = [
    ["a backup that's half configured", () => ({ COACH_BACKUP_PASSWORD_FILE: undefined }), /Set COACH_BACKUP_PASSWORD_FILE/],
    ["a backup without its repository", () => ({ COACH_BACKUP_REPOSITORY: undefined }), /Set COACH_BACKUP_REPOSITORY/],
    ["a repository that isn't on the drive", () => ({ COACH_BACKUP_REPOSITORY: "/mnt/other/coach" }), /COACH_BACKUP_REPOSITORY.*COACH_BACKUP_DRIVE/],
    ["the whole drive as the repository", () => ({ COACH_BACKUP_REPOSITORY: "/mnt/drive" }), /COACH_BACKUP_REPOSITORY.*COACH_BACKUP_DRIVE/],
    ["the root disk as the drive", () => ({ COACH_BACKUP_DRIVE: "/" }), /COACH_BACKUP_DRIVE/],
    [
      "a repository in the documents folder, which would sync it",
      ({ documents }) => ({ COACH_BACKUP_DRIVE: documents, COACH_BACKUP_REPOSITORY: `${documents}/backup` }),
      /COACH_BACKUP_REPOSITORY.*COACH_DOCUMENTS/,
    ],
    [
      "a password where the server sees it",
      ({ databaseFolder }) => ({ COACH_BACKUP_PASSWORD_FILE: `${databaseFolder}/password` }),
      /COACH_BACKUP_PASSWORD_FILE.*COACH_DATABASE/,
    ],
    [
      "a password beside what it opens",
      () => ({ COACH_BACKUP_PASSWORD_FILE: "/mnt/drive/coach/password" }),
      /COACH_BACKUP_PASSWORD_FILE.*COACH_BACKUP_REPOSITORY/,
    ],
    ["a time that isn't one", () => ({ COACH_BACKUP_AT: "25:00" }), /COACH_BACKUP_AT/],
  ];
  it.each(refused)("refuses %s", async (_, settings, message) => {
    const server = homeServer();
    server.configure({ ...server.backup, ...settings(server) });
    const { code, output } = await server.coach(["unit"]);
    expect(output).toMatch(message);
    expect(code).toBe(1);
  });
});
