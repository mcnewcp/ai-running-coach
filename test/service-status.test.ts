// What `coach status` and `coach tools` say, with the server really running
// (in this process) and a stand-in for what systemd reports.
import { chmodSync, copyFileSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { type AddressInfo, connect, createServer } from "node:net";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { type HomeServer, homeServer } from "./home-server";
import { storage, url } from "./mcp";

const UNIT = "ai-running-coach.service";
const SYNC = "obsidian-sync.service";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const seconds = (date: Date) => `@${Math.floor(date.getTime() / 1000)}`;

/** Fills `server` in as a home server where all is well. */
async function install(server: HomeServer): Promise<void> {
  server.configure({
    COACH_PORT: url.port,
    COACH_DATABASE: storage.database,
    COACH_DOCUMENTS: storage.documents,
    COACH_SYNC_SERVICE: SYNC,
  });
  const copy = join(server.app, "releases/one");
  mkdirSync(copy, { recursive: true });
  writeFileSync(join(copy, "release.json"), JSON.stringify({ ref: "v1", commit: COMMIT, node: "v24.15.0" }));
  symlinkSync("releases/one", join(server.app, "current"));
  await server.coach(["unit"]);
  copyFileSync(join(server.app, UNIT), server.installedUnit);
  running(server);
  server.systemd(SYNC, { LoadState: "loaded", ActiveState: "active" });
}

/** What systemd reports for the service, running unless `changes` say otherwise. */
function running(server: HomeServer, changes: Record<string, string> = {}): void {
  server.systemd(UNIT, {
    LoadState: "loaded",
    ActiveState: "active",
    SubState: "running",
    UnitFileState: "enabled",
    FragmentPath: server.installedUnit,
    DropInPaths: "",
    NeedDaemonReload: "no",
    // This process, where the server runs.
    MainPID: String(process.pid),
    ExecMainStartTimestamp: seconds(new Date(Date.now() + 2000)),
    ...changes,
  });
}

let server: HomeServer;
beforeEach(async () => {
  chmodSync(storage.database, 0o600);
  server = homeServer();
  await install(server);
});

describe("coach status", () => {
  it("says the service is running, what's deployed, that the stores answer and that the vault is syncing", async () => {
    const { code, output } = await server.coach(["status"]);
    expect(output).toMatch(/✓ Service +running since .*starts at boot/);
    expect(output).toMatch(/✓ Deployed +v1 \(0123456789ab\)/);
    expect(output).toMatch(/✓ Database +answers/);
    expect(output).toMatch(/✓ Documents +answer/);
    expect(output).toMatch(/✓ Vault sync +active/);
    expect(output).not.toContain("✗");
    expect(code).toBe(0);
  });

  const problems: [string, Record<string, string>, RegExp][] = [
    ["isn't running", { ActiveState: "failed", SubState: "failed", MainPID: "0" }, /✗ Service +failed/],
    ["keeps failing to start", { ActiveState: "activating", SubState: "auto-restart", MainPID: "0" }, /✗ Service +activating \(auto-restart\)/],
    ["won't start at boot", { UnitFileState: "disabled" }, /✗ Service .*doesn't start at boot/],
    ["is still running what was there before the deploy", { ExecMainStartTimestamp: "@1000000000" }, /✗ Deployed .*restart/],
    ["has a unit systemd hasn't reloaded", { NeedDaemonReload: "yes" }, /✗ Unit .*daemon-reload/],
    ["has a unit changed by a drop-in", { DropInPaths: "/etc/systemd/system/x.d/override.conf" }, /✗ Unit .*override\.conf/],
  ];
  it.each(problems)("fails when the service %s", async (_, changes, message) => {
    running(server, changes);
    const { code, output } = await server.coach(["status"]);
    expect(output).toMatch(message);
    expect(code).toBe(1);
  });

  it("fails when the installed unit isn't the one the configuration gives", async () => {
    writeFileSync(server.installedUnit, "[Service]\n");
    const { code, output } = await server.coach(["status"]);
    expect(output).toMatch(/✗ Unit .*coach unit/);
    expect(code).toBe(1);
  });

  it("asks again when the service has only just started and doesn't answer yet", async () => {
    // Passes everything on to the server, except the first connection, which it drops.
    let dropped = 0;
    const slowStarter = createServer((client) => {
      if (dropped++ === 0) return void client.destroy();
      const onward = connect(Number(url.port), url.hostname);
      client.pipe(onward).pipe(client);
      client.on("error", () => onward.destroy());
      onward.on("error", () => client.destroy());
    });
    await new Promise<void>((resolve) => slowStarter.listen(0, url.hostname, resolve));
    try {
      server.configure({
        COACH_PORT: String((slowStarter.address() as AddressInfo).port),
        COACH_DATABASE: storage.database,
        COACH_DOCUMENTS: storage.documents,
        COACH_SYNC_SERVICE: SYNC,
      });
      const { code, output } = await server.coach(["status"]);
      expect(dropped).toBeGreaterThan(1);
      expect(output).not.toContain("✗");
      expect(code).toBe(0);
    } finally {
      slowStarter.close();
    }
  });

  it("fails when the server doesn't answer and the service started a while ago", async () => {
    running(server, { ExecMainStartTimestamp: seconds(new Date(Date.now() - 60_000)) });
    server.configure({ COACH_PORT: "1", COACH_DATABASE: storage.database, COACH_DOCUMENTS: storage.documents });
    const { code, output } = await server.coach(["status"]);
    expect(output).toMatch(/✗ Database +/);
    expect(output).toMatch(/✗ Documents +/);
    expect(code).toBe(1);
  });

  it("fails when others on the machine can open the database", async () => {
    chmodSync(storage.database, 0o644);
    const { code, output } = await server.coach(["status"]);
    expect(output).toMatch(/✗ Database .*chmod/);
    expect(code).toBe(1);
  });

  it("fails when the documents folder is a symlink", async () => {
    const link = join(server.home, "Coach Link");
    symlinkSync(storage.documents, link);
    server.configure({ COACH_PORT: url.port, COACH_DATABASE: storage.database, COACH_DOCUMENTS: link });
    const { code, output } = await server.coach(["status"]);
    expect(output).toMatch(/COACH_DOCUMENTS.*symlink/);
    expect(code).toBe(1);
  });

  it("fails when the vault's sync service isn't active", async () => {
    server.systemd(SYNC, { LoadState: "loaded", ActiveState: "inactive" });
    const { code, output } = await server.coach(["status"]);
    expect(output).toMatch(/✗ Vault sync +inactive/);
    expect(code).toBe(1);
  });

  it("doesn't mind when the configuration names no sync service, and says so", async () => {
    server.configure({ COACH_PORT: url.port, COACH_DATABASE: storage.database, COACH_DOCUMENTS: storage.documents });
    const { code, output } = await server.coach(["status"]);
    expect(output).toMatch(/- Vault sync +not checked/);
    expect(code).toBe(0);
  });

  it("says when nothing is installed yet", async () => {
    const { code, output } = await homeServer().coach(["status"]);
    expect(output).toMatch(/✗ Service +not installed/);
    expect(output).toMatch(/✗ Deployed +nothing/);
    expect(code).toBe(1);
  });
});

describe("coach tools", () => {
  it("lists the tools an MCP client gets from the installed server", async () => {
    const { code, output } = await server.coach(["tools"]);
    expect(output).toMatch(/^get_coaching_context$/m);
    expect(output).toMatch(/28 tools/);
    expect(code).toBe(0);
  });

  it("fails when there's no server", async () => {
    server.configure({ COACH_PORT: "1" });
    const { code, output } = await server.coach(["tools"]);
    expect(output).toMatch(/127\.0\.0\.1:1/);
    expect(code).toBe(1);
  });
});
