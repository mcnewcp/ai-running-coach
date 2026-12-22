// One-off commands under the service's fence, and the proof that it holds.
// systemd's own part of the fence needs root, so it's only proven on the
// runner's machine (docs/home-server.md). Here: what systemd is asked for, and
// that the proof fails when there's no fence.
import { copyFileSync, mkdirSync, readdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type HomeServer, homeServer } from "./home-server";

const UNIT = "ai-running-coach.service";
const REPO = join(import.meta.dirname, "..");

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
