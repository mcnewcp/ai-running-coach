// One-off commands under the service's fence, and the proof that it holds.
// systemd's own part of the fence needs root, so it's only proven on the
// runner's machine (docs/home-server.md). Here: what systemd is asked for, and
// that the proof fails when there's no fence.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type HomeServer, homeServer } from "./home-server";

const UNIT = "ai-running-coach.service";
const REPO = join(import.meta.dirname, "..");

/** Has the user's own systemd, which needs no root, run `true` in a transient unit. */
const systemdRun = (...options: string[]) => spawnSync("systemd-run", ["--user", "--quiet", "--collect", ...options, "true"], { encoding: "utf8" });
const hasSystemd = systemdRun("--wait").status === 0;

/** Installs the unit, for a service that's stopped unless `changes` say otherwise. */
async function install(server: HomeServer, changes: Record<string, string> = {}): Promise<void> {
  await server.coach(["unit"]);
  copyFileSync(join(server.app, UNIT), server.installedUnit);
  server.systemd(UNIT, { LoadState: "loaded", ActiveState: "inactive", FragmentPath: server.installedUnit, ...changes });
}

describe("coach run", () => {
  it("runs a script of the deployed copy with every line of the installed unit's fence", async () => {
    const server = homeServer();
    await install(server);
    const { code } = await server.coach(["run", "--", "scripts/import.ts", "--dry-run", "$HOME"]);
    expect(code).toBe(0);

    const sudo = server.lastSudo();
    expect(sudo[0]).toBe("systemd-run");
    expect(sudo).toContain("--property=User=runner");
    expect(sudo).toContain("--property=ProtectHome=tmpfs");
    expect(sudo).toContain(`--property=BindPaths="${server.databaseFolder}" "${server.documents}"`);
    expect(sudo).toContain("--property=CapabilityBoundingSet=");
    expect(sudo.filter((argument) => argument.startsWith("--property=SystemCallFilter="))).toHaveLength(2);
    expect(sudo.join("\n")).not.toMatch(/ExecStart|Restart/);
    expect(sudo.slice(sudo.indexOf("--"))).toEqual([
      "--",
      join(server.app, "current/node"),
      `--env-file=${server.configFile}`,
      "--import",
      "tsx",
      "scripts/import.ts",
      "--dry-run",
      "$HOME",
    ]);
  });

  // A unit file takes a list of addresses, but systemd-run's --property only one that's a name.
  it("gives systemd-run each address that may reach the server as a property of its own", async () => {
    const server = homeServer({ COACH_HOST: "192.0.2.1", COACH_CLIENTS: "192.0.2.7 198.51.100.0/24" });
    await install(server);
    await server.coach(["run", "--", "scripts/import.ts"]);
    expect(server.lastSudo().filter((argument) => argument.startsWith("--property=IPAddress"))).toEqual([
      "--property=IPAddressDeny=any",
      "--property=IPAddressAllow=localhost",
      "--property=IPAddressAllow=192.0.2.1",
      "--property=IPAddressAllow=192.0.2.7",
      "--property=IPAddressAllow=198.51.100.0/24",
    ]);
  });

  it("shows the script what --read names, to read only", async () => {
    const server = homeServer();
    await install(server);
    const archive = join(server.home, "the archive");
    mkdirSync(archive);
    await server.coach(["run", "--read", archive, "--", "scripts/import.ts"]);
    expect(server.lastSudo()).toContain(`--property=BindReadOnlyPaths="${archive}"`);

    const missing = await server.coach(["run", "--read", join(server.home, "nowhere"), "--", "scripts/import.ts"]);
    expect(missing.output).toMatch(/nowhere/);
    expect(missing.code).toBe(1);
  });

  it.each(["active", "activating"])("refuses while the service is %s, because the stores can't be shared", async (ActiveState) => {
    const server = homeServer();
    await install(server, { ActiveState });
    const { code, output } = await server.coach(["run", "--", "scripts/import.ts"]);
    expect(output).toContain(`sudo systemctl stop ${UNIT}`);
    expect(code).toBe(1);
    expect(() => server.lastSudo()).toThrow();
  });

  it("refuses when the unit isn't installed, because the fence is the installed unit's", async () => {
    const { code, output } = await homeServer().coach(["run", "--", "scripts/import.ts"]);
    expect(output).toMatch(/isn't installed/);
    expect(code).toBe(1);
  });

  it("only prints the command with --print", async () => {
    const server = homeServer();
    await install(server, { ActiveState: "active" });
    const { code, output } = await server.coach(["fence", "--print"]);
    expect(output).toMatch(/^sudo systemd-run /);
    expect(output).toContain(`'--property=BindPaths="${server.databaseFolder}" "${server.documents}"'`);
    expect(code).toBe(0);
    expect(() => server.lastSudo()).toThrow();
  });
});

it.each([["fence"], ["run", "--", "scripts/import.ts"]])("coach %s refuses a documents folder that has become a symlink", async (...command) => {
  const server = homeServer();
  await install(server);
  renameSync(server.documents, join(server.vault, "Elsewhere"));
  symlinkSync("Elsewhere", server.documents);
  const { code, output } = await server.coach(command);
  expect(output).toMatch(/COACH_DOCUMENTS.*symlink/);
  expect(code).toBe(1);
  expect(() => server.lastSudo()).toThrow();
});

describe("coach fence", () => {
  it("runs the proof under the fence, whether or not the service is running", async () => {
    const server = homeServer();
    await install(server, { ActiveState: "active" });
    expect((await server.coach(["fence"])).code).toBe(0);
    expect(server.lastSudo().at(-1)).toBe("service/probe.ts");
  });

  it("proves the backup's fence too, when there's a backup", async () => {
    const server = homeServer();
    server.configure(server.backup);
    await install(server);
    const before = await server.coach(["fence"]);
    expect(before.output).toMatch(/ai-running-coach-backup\.service isn't installed/);
    expect(before.code).toBe(1);

    const name = "ai-running-coach-backup.service";
    copyFileSync(join(server.app, name), `${server.installedUnit}-backup`);
    server.systemd(name, { LoadState: "loaded", FragmentPath: `${server.installedUnit}-backup` });
    expect((await server.coach(["fence"])).code).toBe(0);
    const sudo = server.lastSudo();
    expect(sudo.slice(-2)).toEqual(["service/probe.ts", "backup"]);
    expect(sudo).toContain('--property=BindPaths="-/mnt/drive/coach"');
    expect(sudo.join("\n")).not.toMatch(/ExecStart|Timeout/);
  });

  // Only that systemd-run can read every line: without root, the fence itself can't be set up.
  it.skipIf(!hasSystemd)("asks for both fences in a way the real systemd-run understands", async () => {
    const server = homeServer({ COACH_HOST: "192.0.2.1", COACH_CLIENTS: "192.0.2.7 198.51.100.0/24 2001:db8::1" });
    const understood = () => {
      // The user's systemd would leave a real state folder in the home directory.
      const properties = server.lastSudo().filter((argument) => /^--property=(?!StateDirectory)/.test(argument));
      expect(properties).toContain("--property=ProtectHome=tmpfs");
      const { status, stderr } = systemdRun("--no-block", ...properties);
      expect(stderr).toBe("");
      expect(status).toBe(0);
    };
    await install(server);
    await server.coach(["fence"]);
    understood();

    server.configure({ ...server.backup, COACH_HOST: "192.0.2.1", COACH_CLIENTS: "192.0.2.7" });
    await server.coach(["unit"]);
    const name = "ai-running-coach-backup.service";
    copyFileSync(join(server.app, name), `${server.installedUnit}-backup`);
    server.systemd(name, { LoadState: "loaded", FragmentPath: `${server.installedUnit}-backup` });
    await server.coach(["fence"]);
    expect(server.lastSudo().at(-1)).toBe("backup");
    understood();
  });

  it("proves nothing about the backup without a fence", async () => {
    const server = homeServer();
    server.configure({ ...server.backup, COACH_BACKUP_DRIVE: join(server.folder, "drive"), COACH_BACKUP_REPOSITORY: join(server.folder, "drive/coach") });
    mkdirSync(join(server.app, "current"));
    mkdirSync(join(server.folder, "drive/coach"), { recursive: true });
    const probe = [process.execPath, `--env-file=${server.configFile}`, join(REPO, "service/probe.ts"), "backup"];
    const { code, output } = await server.run(probe);
    expect(code).toBe(1);
    expect(output).toMatch(/✓ write in the backup's repository/);
    expect(output).toMatch(/✗ write beside the backup's repository/);
    expect(output).toMatch(/✗ write in the documents folder/);
    expect(output).toMatch(/✗ write in the database's folder/);
    expect(output).toMatch(/✓ read the documents folder/);
    expect(output).toMatch(/✓ read the database's folder/);
    expect(output).toMatch(/✗ open a Unix socket/);
    for (const folder of [server.documents, server.databaseFolder, join(server.folder, "drive/coach")]) expect(readdirSync(folder)).toEqual([]);
  });

  it("proves nothing without a fence: each thing that should be refused is reported, and nothing is left behind", async () => {
    const server = homeServer();
    mkdirSync(join(server.app, "current"));
    writeFileSync(join(server.vault, "private.md"), "synthetic");
    writeFileSync(join(server.home, "private.md"), "synthetic");
    const probe = [process.execPath, `--env-file=${server.configFile}`, join(REPO, "service/probe.ts")];
    const { code, output } = await server.run(probe);
    expect(code).toBe(1);
    expect(output).toMatch(/✓ write in the documents folder/);
    expect(output).toMatch(/✓ write in the database's folder/);
    expect(output).toMatch(/✗ write beside the documents folder/);
    expect(output).toMatch(/✗ write in the home directory/);
    expect(output).toMatch(/✗ write in the deployed copy/);
    expect(output).toMatch(/✗ see anything else beside the documents folder/);
    expect(output).toMatch(/✗ see anything else in the home directory/);
    expect(output).toMatch(/✗ open a Unix socket/);
    expect(output).not.toContain("private.md");
    for (const folder of [server.documents, server.databaseFolder, join(server.app, "current")]) expect(readdirSync(folder)).toEqual([]);
    expect(readdirSync(server.vault).sort()).toEqual(["Coach Folder", "private.md"]);
  });
});
