// The coach's VM: what `coach vm` asks Incus for, what it renders for the
// runner to install, and what it puts in the VM. Incus is a stand-in
// (test/incus.ts), so nothing here shows that the firewall or the VM work.
// `coach vm fence` and `coach vm status` do that on the machine itself.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { type HomeServer, homeServer } from "./home-server";
import { values } from "./unit-file";

const HOST = "10.231.47.1";
const VM = "10.231.47.2";
const REPO = join(import.meta.dirname, "..");
const VM_UNIT = "ai-running-coach-vm.service";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FOR_THE_VM = { COACH_HOST: HOST, COACH_CLIENTS: VM };

let server: HomeServer;
beforeEach(() => {
  server = homeServer(FOR_THE_VM);
});

describe("coach vm create", () => {
  it("makes a VM of its own: its own storage, network, profile and address, and nothing of this machine's", async () => {
    const { code, output } = await server.coach(["vm", "create"]);
    expect(output).toContain("sudo systemctl enable --now ai-running-coach-vm.service");
    expect(code).toBe(0);

    const { storage, network, profile, vms } = server.incus.state;
    expect(Object.keys(storage)).toEqual(["running-coach"]);
    expect(network.coachbr0).toEqual(expect.arrayContaining([`ipv4.address=${HOST}/24`, "ipv4.nat=true", "ipv6.address=none"]));
    const definition = profile["running-coach"]!;
    expect(definition).toMatch(/limits\.memory: 2GiB/);
    expect(definition).toMatch(/pool: running-coach/);
    expect(definition).toMatch(/network: coachbr0/);
    expect(definition).toContain(`ipv4.address: ${VM}`);
    expect(definition).not.toMatch(/source:/);
    expect(definition).not.toMatch(/@[A-Z]+@/);
    expect(server.incus.calls).toContain("init images:ubuntu/26.04/cloud running-coach --vm --profile running-coach");
    // It has no fence yet, so it isn't started, and Incus doesn't start it by itself at boot.
    expect(vms["running-coach"]?.status).toBe("Stopped");
    expect(definition).toMatch(/boot\.autostart: "false"/);
  });

  it("can be run again, which brings the network and the profile up to date and leaves the VM alone", async () => {
    await server.coach(["vm", "create"]);
    server.configure({ ...FOR_THE_VM, COACH_CLIENTS: "10.231.47.9" });
    const { code } = await server.coach(["vm", "create"]);
    expect(code).toBe(0);
    expect(server.incus.state.profile["running-coach"]).toContain("ipv4.address: 10.231.47.9");
    expect(server.incus.calls.filter((call) => call.startsWith("init"))).toHaveLength(1);
  });

  it("renders the firewall and a unit that loads it before it starts the VM", async () => {
    server.configure({ ...FOR_THE_VM, COACH_PORT: "8123" });
    const { output } = await server.coach(["vm", "create"]);
    const rules = readFileSync(join(server.app, "ai-running-coach-vm.nft"), "utf8");
    expect(rules).toContain(`ip saddr ${VM} ip daddr ${HOST} tcp dport 8123 accept`);
    expect(rules).not.toMatch(/@[A-Z]+@/);
    const unit = readFileSync(join(server.app, "ai-running-coach-vm.service"), "utf8");
    // Without a leading -, which would let the VM start with no firewall.
    expect(values(unit, "ExecStartPre")[0]).toBe("/usr/sbin/nft -f /etc/ai-running-coach/vm.nft");
    expect(values(unit, "ExecStart")[0]).toContain("incus start running-coach");
    // Nothing else on the machine depends on it.
    expect(unit).not.toMatch(/^(RequiredBy|Before|Conflicts)=/m);

    expect(output).toContain(`sudo install -D -m 0644 '${server.app}/ai-running-coach-vm.nft' /etc/ai-running-coach/vm.nft`);
    expect(output).toContain(`sudo ufw allow in on coachbr0 from ${VM} to ${HOST} port 8123 proto tcp`);
  });

  it("has the firewall, the unit and the profile name the network and the VM that Incus is asked for", async () => {
    const { output } = await server.coach(["vm", "create"]);
    const { network, vms, profile } = server.incus.state;
    const [bridge] = Object.keys(network);
    const [vm] = Object.keys(vms);
    const every = (text: string, pattern: RegExp) => [...new Set([...text.matchAll(pattern)].map(([, name]) => name))];
    const rules = readFileSync(join(server.app, "ai-running-coach-vm.nft"), "utf8");
    expect(every(rules, /[io]ifname "([^"]+)"/g)).toEqual([bridge]);
    const unit = readFileSync(join(server.app, VM_UNIT), "utf8");
    expect(every(unit, / -[io] (\S+)/g)).toEqual([bridge]);
    expect(every(unit, /incus (?:start|stop|info) (\S+)/g)).toEqual([vm]);
    expect(every(profile[vm!]!, /network: (\S+)/g)).toEqual([bridge]);
    // The user every command in the VM is run as (test/incus-command.mjs).
    expect(every(profile[vm!]!, /- name: (\S+)/g)).toEqual(["coach"]);
    // The unit loads the rules from where the runner is told to install them.
    expect(every(unit, /nft -f (\S+)/g)).toEqual(every(output, /\.nft' (\S+)/g));
  });

  const refused: [string, Record<string, string | undefined>, RegExp][] = [
    ["a server only this machine reaches", { COACH_HOST: "127.0.0.1", COACH_CLIENTS: undefined }, /COACH_HOST/],
    ["an address that isn't private", { COACH_HOST: "192.0.2.1", COACH_CLIENTS: "192.0.2.2" }, /COACH_HOST.*private/],
    ["more than one client, which leaves open which is the VM", { COACH_CLIENTS: `${VM} 10.231.47.3` }, /COACH_CLIENTS/],
    ["a range for the VM", { COACH_CLIENTS: "10.231.47.0/24" }, /COACH_CLIENTS/],
    ["a VM on another network than the server's address", { COACH_CLIENTS: "10.231.48.2" }, /COACH_CLIENTS/],
    ["a VM with the server's address", { COACH_CLIENTS: HOST }, /COACH_CLIENTS/],
    ["the network's own address for the VM", { COACH_CLIENTS: "10.231.47.0" }, /COACH_CLIENTS/],
    ["the network's own address for the server", { COACH_HOST: "10.231.47.0" }, /COACH_HOST/],
    ["the network's broadcast address for the server", { COACH_HOST: "10.231.47.255" }, /COACH_HOST/],
  ];
  it.each(refused)("refuses %s, and creates nothing", async (_, settings, message) => {
    server.configure({ ...FOR_THE_VM, ...settings });
    const { code, output } = await server.coach(["vm", "create"]);
    expect(output).toMatch(message);
    expect(code).toBe(1);
    expect(server.incus.calls).toEqual([]);
  });

  const own = Object.values(networkInterfaces()).flat().find((address) => address?.family === "IPv4" && /^(10|192\.168)\./.test(address.address));
  it.skipIf(!own)("refuses a network this machine is already on", async () => {
    const network = own!.address.split(".").slice(0, 3).join(".");
    server.configure({ COACH_HOST: `${network}.253`, COACH_CLIENTS: `${network}.254` });
    const { code, output } = await server.coach(["vm", "create"]);
    expect(output).toMatch(/already on/);
    expect(code).toBe(1);
    expect(server.incus.calls).toEqual([]);
  });
});

/** A home server with a deployed copy and the VM running behind its firewall. `files` go over the copy's. */
function installed(files: Record<string, string> = {}): void {
  const copy = join(server.app, "releases/one");
  mkdirSync(copy, { recursive: true });
  for (const path of ["CLAUDE.md", "GLOSSARY.md", "resources", "service"]) cpSync(join(REPO, path), join(copy, path), { recursive: true });
  for (const [path, content] of Object.entries(files)) writeFileSync(join(copy, path), content);
  writeFileSync(join(copy, "release.json"), JSON.stringify({ ref: "v1", commit: COMMIT, node: "v24.15.0" }));
  symlinkSync("releases/one", join(server.app, "current"));
  server.incus.haveVm();
  server.systemd(VM_UNIT, { LoadState: "loaded", ActiveState: "active", UnitFileState: "enabled" });
  server.incus.reply("claude --version", { output: "2.1.0 (Claude Code)\n" });
  server.incus.reply("is-enabled coach-remote-control.service", { code: 1, output: "disabled\n" });
}

/** Unpacks what the last update put in the VM, and returns the folder and each path's mode and owner. */
function pushed(): { folder: string; list: string[] } {
  const archive = server.incus.stdinOf("tar ");
  const folder = join(server.folder, "in-the-vm");
  mkdirSync(folder, { recursive: true });
  execFileSync("tar", ["-xf", archive, "-C", folder, "--no-same-owner"]);
  const list = execFileSync("tar", ["-tvf", archive, "--numeric-owner"], { encoding: "utf8" });
  return { folder, list: list.trimEnd().split("\n") };
}

describe("coach vm update", () => {
  beforeEach(() => installed());

  it("puts the deployed copy's Coaching Framework in the VM, with the server's address, all root's", async () => {
    // Not what's in the checkout the command runs from.
    writeFileSync(join(server.app, "current/CLAUDE.md"), "the deployed framework");
    const { code, output } = await server.coach(["vm", "update"]);
    expect(output).toMatch(/v1 \(0123456789ab\)/);
    expect(code).toBe(0);

    const { folder, list } = pushed();
    const project = join(folder, "srv/coach");
    expect(readFileSync(join(project, "CLAUDE.md"), "utf8")).toBe("the deployed framework");
    expect(readdirSync(project).sort()).toEqual([".mcp.json", "CLAUDE.md", "GLOSSARY.md", "release.json", "resources"]);
    expect(readdirSync(join(project, "resources"))).toContain("strength-training.md");
    expect(JSON.parse(readFileSync(join(project, ".mcp.json"), "utf8"))).toEqual({
      mcpServers: { "ai-running-coach": { type: "http", url: `http://${HOST}:8787/mcp` } },
    });
    for (const line of list) expect(line).toMatch(/^(drwxr-xr-x|-rw-r--r--|-rwxr-xr-x) 0\/0 /);
    // Nothing above its own places, whose owner and mode unpacking would change.
    expect(list.filter((line) => / (srv|etc|usr)(\/|\/local\/|\/local\/lib\/|\/systemd\/|\/systemd\/system\/)?$/.test(line))).toEqual([]);
  });

  it("allows the coach's tools without prompting, in settings that are Claude Code's managed ones", async () => {
    await server.coach(["vm", "update"]);
    const settings = JSON.parse(readFileSync(join(pushed().folder, "etc/claude-code/managed-settings.json"), "utf8"));
    expect(settings.permissions.allow).toContain("mcp__ai-running-coach");
    expect(settings.enabledMcpjsonServers).toEqual(["ai-running-coach"]);
    // Only this server, whatever it's called.
    expect(settings.allowedMcpServers).toEqual([{ serverUrl: `http://${HOST}:8787/mcp` }]);
    expect(settings.allowManagedMcpServersOnly).toBe(true);
    expect(settings.allowManagedPermissionRulesOnly).toBe(true);
  });

  it("leaves on what Remote Control needs: turning telemetry off would turn off the feature flags it reads", async () => {
    await server.coach(["vm", "update"]);
    const { env } = JSON.parse(readFileSync(join(pushed().folder, "etc/claude-code/managed-settings.json"), "utf8"));
    // From Claude Code's documentation of its environment variables.
    for (const name of ["DISABLE_TELEMETRY", "DO_NOT_TRACK", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CODE_DISABLE_FEATURE_FLAGS", "DISABLE_GROWTHBOOK"]) {
      expect(env).not.toHaveProperty(name);
    }
    expect(env).toHaveProperty("DISABLE_UPDATES", "1");
  });

  it("has Remote Control start again however it ended and however often, since it ends after 10 minutes without internet", async () => {
    await server.coach(["vm", "update"]);
    const unit = readFileSync(join(pushed().folder, "etc/systemd/system/coach-remote-control.service"), "utf8");
    expect(values(unit, "Restart")).toEqual(["always"]);
    expect(values(unit, "StartLimitIntervalSec")).toEqual(["0"]);
    // With a login that's no good it fails every time, so it slows down.
    expect(values(unit, "RestartSec")).toEqual(["10"]);
    expect(values(unit, "RestartSteps")).toEqual(["6"]);
    expect(values(unit, "RestartMaxDelaySec")).toEqual(["300"]);
  });

  it("takes a snapshot before it changes anything, and keeps the last three", async () => {
    const names = ["before-20310101T000000Z", "before-20310102T000000Z", "before-20310103T000000Z"];
    server.incus.haveVm({ snapshots: ["mine", ...names] });
    await server.coach(["vm", "update"]);
    const { snapshots } = server.incus.state.vms["running-coach"]!;
    expect(snapshots).toHaveLength(4);
    expect(snapshots).toEqual(expect.arrayContaining(["mine", names[1], names[2]]));

    const calls = server.incus.calls;
    const snapshot = calls.findIndex((call) => call.startsWith("snapshot create running-coach before-"));
    expect(snapshot).toBeGreaterThan(-1);
    const change = calls.findIndex((call) => call.startsWith("file push") || call.includes("tar ") || call.includes("systemctl stop"));
    expect(change).toBeGreaterThan(snapshot);
  });

  it("puts in the Claude Code the configuration names, unless the VM has that version", async () => {
    await server.coach(["vm", "update"]);
    expect(server.incus.calls.filter((call) => call.startsWith("file push"))).toEqual([]);

    server.incus.reply("claude --version", { output: "2.0.0 (Claude Code)\n" });
    const { code, output } = await server.coach(["vm", "update"]);
    expect(server.incus.calls.find((call) => call.startsWith("file push"))).toMatch(/--uid 0 --gid 0 --mode 0755 .*\/claude running-coach\/usr\/local\/bin\/claude$/);
    // The stand-in's VM still has the old one, as if the new one couldn't run there.
    expect(output).toMatch(/2\.0\.0.*2\.1\.0/s);
    expect(code).toBe(1);
  });

  it("restarts Remote Control if it's on, and otherwise says how to turn it on", async () => {
    const first = await server.coach(["vm", "update"]);
    expect(first.output).toContain("coach vm login");
    expect(server.incus.calls.some((call) => call.includes("systemctl restart"))).toBe(false);

    server.incus.reply("is-enabled coach-remote-control.service", { output: "enabled\n" });
    const second = await server.coach(["vm", "update"]);
    expect(second.output).not.toContain("coach vm login");
    expect(server.incus.calls.findLast((call) => call.includes("systemctl"))).toContain("systemctl restart coach-remote-control.service");
  });

  it("says how to go back when it fails halfway", async () => {
    server.incus.reply("tar ", { code: 2, output: "no space left" });
    const { code, output } = await server.coach(["vm", "update"]);
    expect(output).toContain("coach vm rollback");
    expect(code).toBe(1);
  });

  it("takes no new snapshot until an update has worked again, so the ones that are kept are all of a VM that did", async () => {
    server.incus.haveVm({ snapshots: ["before-20310101T000000Z"] });
    const snapshots = () => server.incus.state.vms["running-coach"]!.snapshots;
    server.incus.reply("tar ", { code: 2, output: "no space left" });
    await server.coach(["vm", "update"]);
    const afterTheFirst = snapshots();
    expect(afterTheFirst).toHaveLength(2);
    for (let i = 0; i < 3; i++) await server.coach(["vm", "update"]);
    expect(snapshots()).toEqual(afterTheFirst);

    server.incus.reply("tar ", {});
    expect((await server.coach(["vm", "update"])).code).toBe(0);
    expect(snapshots()).toEqual(afterTheFirst);
    expect((await server.coach(["vm", "update"])).code).toBe(0);
    expect(snapshots()).toHaveLength(3);
  });

  const notReady: [string, () => void, RegExp][] = [
    ["there's no VM", () => server.incus.haveNoVm(), /coach vm create/],
    ["the VM is stopped", () => server.incus.haveVm({ status: "Stopped" }), new RegExp(`sudo systemctl restart ${VM_UNIT}`)],
    ["the firewall isn't loaded", () => server.systemd(VM_UNIT, { LoadState: "loaded", ActiveState: "failed" }), /firewall/],
    ["the VM couldn't be set up", () => server.incus.reply("cloud-init status", { code: 1, output: "status: error" }), /cloud-init/],
    ["the deployed copy isn't whole", () => rmSync(join(server.app, "current/GLOSSARY.md")), /^The archive for the VM couldn't be made: .*GLOSSARY\.md/m],
    ["nothing is deployed", () => rmSync(join(server.app, "current")), /coach deploy/],
    ["the configuration names no Claude Code", () => server.configure({ ...FOR_THE_VM, COACH_CLAUDE: undefined }), /COACH_CLAUDE/],
  ];
  it.each(notReady)("changes nothing when %s", async (_, change, message) => {
    change();
    const { code, output } = await server.coach(["vm", "update"]);
    expect(output).toMatch(message);
    expect(code).toBe(1);
    expect(server.incus.calls.filter((call) => /^snapshot create|^file|tar |systemctl stop/.test(call))).toEqual([]);
  });
});

describe("coach vm rollback", () => {
  beforeEach(() => {
    installed();
    server.incus.haveVm({ snapshots: ["mine", "before-20310102T000000Z", "before-20310101T000000Z"] });
  });

  it("goes back to the snapshot the last update took, and starts the VM again", async () => {
    const { code, output } = await server.coach(["vm", "rollback"]);
    expect(output).toContain("before-20310102T000000Z");
    expect(code).toBe(0);
    expect(server.incus.calls.slice(-3)).toEqual([
      "stop running-coach --timeout 60",
      "snapshot restore running-coach before-20310102T000000Z",
      "start running-coach",
    ]);
    expect(server.incus.state.vms["running-coach"]?.status).toBe("Running");
  });

  it("goes back to the last state that worked, however many updates have failed since", async () => {
    const disk = { "/srv/coach": "what the last good update put there" };
    server.incus.haveVm({ disk });
    server.incus.reply("tar ", { code: 2, output: "no space left" });
    for (let i = 0; i < 4; i++) expect((await server.coach(["vm", "update"])).code).toBe(1);
    expect(server.incus.state.vms["running-coach"]?.disk).not.toEqual(disk);
    expect((await server.coach(["vm", "rollback"])).code).toBe(0);
    expect(server.incus.state.vms["running-coach"]?.disk).toEqual(disk);

    // And the next update starts from there, with a snapshot of it.
    const { length } = server.incus.state.vms["running-coach"]!.snapshots;
    await server.coach(["vm", "update"]);
    expect(server.incus.state.vms["running-coach"]?.snapshots).toHaveLength(length + 1);
  });

  it("goes back to the snapshot it's given", async () => {
    await server.coach(["vm", "rollback", "mine"]);
    expect(server.incus.calls).toContain("snapshot restore running-coach mine");
  });

  it("doesn't start the VM without its firewall", async () => {
    server.systemd(VM_UNIT, { LoadState: "loaded", ActiveState: "inactive" });
    const { code, output } = await server.coach(["vm", "rollback"]);
    expect(output).toMatch(/firewall/);
    expect(code).toBe(1);
    expect(server.incus.calls.some((call) => /^(stop|start|snapshot restore)/.test(call))).toBe(false);
  });

  it("fails when no update has taken a snapshot", async () => {
    server.incus.haveVm({ snapshots: ["mine"] });
    const { code, output } = await server.coach(["vm", "rollback"]);
    expect(output).toMatch(/no snapshot/);
    expect(code).toBe(1);
  });
});

describe("coach vm login", () => {
  beforeEach(() => installed());
  const answered = () => server.incus.reply("remoteDialogSeen", {});
  const unanswered = () => server.incus.reply("remoteDialogSeen", { code: 1 });

  it("logs in, asks Remote Control's questions in the terminal, and turns the service on", async () => {
    answered();
    server.incus.reply("login-expiry --date", { output: "2031-04-05\n" });
    const { code, output } = await server.coach(["vm", "login"]);
    expect(output).toContain("2031-04-05");
    expect(code).toBe(0);
    const calls = server.incus.calls;
    const order = ["claude auth login", "claude remote-control", "systemctl enable coach-remote-control.service", "systemctl restart coach-remote-control.service"];
    const places = order.map((text) => calls.findIndex((call) => call.includes(text)));
    expect(places).not.toContain(-1);
    expect(places).toEqual([...places].sort((a, b) => a - b));
    // In the runner's terminal, in the project, where the questions are about.
    expect(calls[places[1]!]).toMatch(/^exec running-coach -t .*cd \/srv\/coach/);
  });

  it("only logs in again and restarts the service when it's on already", async () => {
    server.incus.reply("is-enabled coach-remote-control.service", { output: "enabled\n" });
    const { code } = await server.coach(["vm", "login"]);
    expect(code).toBe(0);
    expect(server.incus.calls.some((call) => call.includes("claude auth login"))).toBe(true);
    expect(server.incus.calls.some((call) => call.includes("claude remote-control"))).toBe(false);
    expect(server.incus.calls.some((call) => call.includes("systemctl restart coach-remote-control.service"))).toBe(true);
  });

  it("leaves the service off while Remote Control's question isn't answered, because it would wait for that forever", async () => {
    unanswered();
    const { code, output } = await server.coach(["vm", "login"]);
    expect(output).toMatch(/coach vm login/);
    expect(code).toBe(1);
    expect(server.incus.calls.some((call) => call.includes("systemctl enable"))).toBe(false);
  });

  it("stops when the login didn't work", async () => {
    server.incus.reply("claude auth login", { code: 1 });
    const { code } = await server.coach(["vm", "login"]);
    expect(code).toBe(1);
    expect(server.incus.calls.some((call) => call.includes("remote-control"))).toBe(false);
  });

  it("shows why the service doesn't keep running", async () => {
    answered();
    server.incus.reply("is-active coach-remote-control.service", { code: 3, output: "activating\n" });
    server.incus.reply("journalctl", { output: "Error: synthetic reason\n" });
    const { code, output } = await server.coach(["vm", "login"]);
    expect(output).toContain("synthetic reason");
    expect(code).toBe(1);
  });
});

describe("coach vm status", () => {
  const inDays = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  beforeEach(async () => {
    installed();
    await server.coach(["vm", "create"]);
    // As the runner installs them.
    cpSync(join(server.app, "ai-running-coach-vm.nft"), rules());
    cpSync(join(server.app, VM_UNIT), unit());
    installedVmUnit();
    server.incus.reply("release.json", { output: JSON.stringify({ ref: "v1", commit: COMMIT }) });
    server.incus.reply("is-enabled coach-remote-control.service", { output: "enabled\n" });
    server.incus.reply("is-active coach-remote-control.service", { output: "active\n" });
    server.incus.reply("login-expiry --date", { output: `${inDays(20)}\n` });
  });
  const rules = () => join(server.folder, "vm.nft");
  const unit = () => join(server.folder, VM_UNIT);
  const installedVmUnit = (changes: Record<string, string> = {}) =>
    server.systemd(VM_UNIT, {
      LoadState: "loaded",
      ActiveState: "active",
      UnitFileState: "enabled",
      FragmentPath: unit(),
      ExecReload: `{ path=/usr/sbin/nft ; argv[]=/usr/sbin/nft -f ${rules()} ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }`,
      ...changes,
    });
  const status = () => server.coach(["vm", "status"]);

  it("says the VM is running, what it has, that it's shared nothing, and when the login ends", async () => {
    const { code, output } = await status();
    expect(output).toMatch(/✓ VM +running, starts at boot/);
    expect(output).toMatch(/✓ Firewall +loaded when the VM's service started.*coach vm fence/);
    expect(output).toMatch(/✓ Shares +nothing/);
    expect(output).toMatch(/✓ Framework +v1 \(0123456789ab\)/);
    expect(output).toMatch(/✓ Server +/);
    expect(output).toMatch(/✓ Remote +running/);
    expect(output).toMatch(new RegExp(`✓ Login +ends on ${inDays(20)}`));
    expect(output).not.toContain("✗");
    expect(code).toBe(0);
  });

  it("doesn't mind a login that ends in more than 7 days, from when the coach says so too", async () => {
    server.incus.reply("login-expiry --date", { output: `${inDays(8)}\n` });
    expect((await status()).output).toMatch(/✓ Login/);
  });

  const problems: [string, () => void, RegExp][] = [
    ["there's no VM", () => server.incus.haveNoVm(), /✗ VM +.*coach vm create/],
    ["the VM is stopped", () => server.incus.haveVm({ status: "Stopped" }), /✗ VM +stopped/],
    ["it won't start at boot", () => installedVmUnit({ UnitFileState: "disabled" }), /✗ VM .*systemctl enable/],
    ["its firewall isn't loaded", () => installedVmUnit({ ActiveState: "failed" }), /✗ Firewall +.*systemctl restart/],
    ["the installed firewall isn't what the configuration gives", () => writeFileSync(rules(), "table inet running_coach {}\n"), /✗ Firewall +.*coach vm create/],
    ["the installed unit isn't the one that goes with it", () => writeFileSync(unit(), "[Service]\n"), /✗ Firewall +.*coach vm create/],
    [
      "a folder of this machine's is shared into it",
      () => server.incus.haveVm({ devices: { ...server.incus.state.vms["running-coach"]!.devices, vault: { type: "disk", source: "/home/synthetic", path: "/mnt" } } }),
      /✗ Shares +.*vault/,
    ],
    ["it's on another network too", () => server.incus.haveVm({ devices: { eth1: { type: "nic", network: "other" } } }), /✗ Shares +.*eth1/],
    ["it has another version than what's deployed", () => server.incus.reply("release.json", { output: JSON.stringify({ ref: "v0", commit: "f".repeat(40) }) }), /✗ Framework +v0 .*coach vm update/],
    ["the server can't be reached from it", () => server.incus.reply("/dev/tcp/", { code: 124 }), /✗ Server +/],
    ["Remote Control is off", () => server.incus.reply("is-active coach-remote-control.service", { code: 3, output: "inactive\n" }), /✗ Remote +inactive/],
    ["Remote Control keeps failing to start", () => server.incus.reply("is-active coach-remote-control.service", { code: 3, output: "activating\n" }), /✗ Remote +activating, .*keeps trying.*journalctl/],
    ["the login ends within 7 days", () => server.incus.reply("login-expiry --date", { output: `${inDays(7)}\n` }), /✗ Login +.*coach vm login/],
    ["the login's end can't be read", () => server.incus.reply("login-expiry --date", { code: 1 }), /✗ Login +.*coach vm login/],
  ];
  it.each(problems)("fails when %s", async (_, change, message) => {
    change();
    const { code, output } = await status();
    expect(output).toMatch(message);
    expect(code).toBe(1);
  });
});

describe("coach vm fence", () => {
  const blocked = { code: 124 };
  beforeEach(() => {
    installed();
    // As with the firewall loaded: nothing answers but the internet and the server.
    server.incus.reply("/dev/tcp/", blocked);
    server.incus.reply("sudo -n true", { code: 1 });
    server.incus.reply("api.anthropic.com 443", {});
    server.incus.reply(`${HOST} 8787`, {});
  });

  it("passes when the VM reaches the internet and the server, and nothing else", async () => {
    const { code, output } = await server.coach(["vm", "fence", "10.99.0.7:22"]);
    expect(output).toMatch(/✓ reach the internet: allowed/);
    expect(output).toMatch(/✓ reach the MCP server: allowed/);
    expect(output).toMatch(/✓ reach another port of this machine: refused/);
    expect(output).toMatch(/✓ reach 10\.99\.0\.7:22: refused/);
    expect(output).toMatch(/✓ change the project, its settings or Claude Code: refused/);
    expect(output).toContain("The fence holds.");
    expect(code).toBe(0);
  });

  const holes: [string, () => void, RegExp][] = [
    ["something connects", () => server.incus.reply("10.99.0.7 22", {}), /✗ reach 10\.99\.0\.7:22: ALLOWED/],
    // The packet got there, or there would be no answer.
    ["something answers that the port is closed", () => server.incus.reply("10.99.0.7 22", { code: 1 }), /✗ reach 10\.99\.0\.7:22: ALLOWED/],
    ["the server can't be reached", () => server.incus.reply(`${HOST} 8787`, blocked), /✗ reach the MCP server: refused/],
    ["the coach can change something", () => server.incus.reply("-writable", { output: "/srv/coach/CLAUDE.md\n" }), /✗ change the project.*ALLOWED.*CLAUDE\.md/],
    ["the coach can become root", () => server.incus.reply("sudo -n true", {}), /✗ become root: ALLOWED/],
  ];
  it.each(holes)("fails when %s", async (_, change, message) => {
    change();
    const { code, output } = await server.coach(["vm", "fence", "10.99.0.7:22"]);
    expect(output).toMatch(message);
    expect(output).toContain("THE FENCE DOESN'T HOLD.");
    expect(code).toBe(1);
  });

  it("refuses an address it can't try", async () => {
    const { code, output } = await server.coach(["vm", "fence", "somewhere"]);
    expect(output).toMatch(/somewhere/);
    expect(code).toBe(1);
  });
});
