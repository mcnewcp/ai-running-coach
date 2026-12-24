// What's in the coach's VM, and how it changes: `coach vm update`, `rollback`
// and `login`. Everything in it is made from the deployed copy and belongs to
// root there, so the coach, a user without root, can't change it:
//
//   /srv/coach/                          the coach's project: the Coaching Framework and .mcp.json
//   /etc/claude-code/managed-settings.json   what the coach may do, over any other setting
//   /usr/local/bin/claude                Claude Code
//   /usr/local/lib/ai-running-coach/     the login warning
//   coach-remote-control.service         Remote Control in the project
import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { endpointAt } from "../src/address.ts";
import { Problem, type ServiceConfig } from "./config.ts";
import { asCoach, checkBehindFirewall, checkRunning, CLAUDE, inVm, LOGIN_EXPIRY, loginEnds, PROJECT, REMOTE_CONTROL, remoteControl, USER } from "./in-vm.ts";
import { incus, incusInTerminal, tryIncus } from "./incus.ts";
import { describe, release } from "./releases.ts";
import { fillIn } from "./unit.ts";
import { VM, vmAddresses } from "./vm.ts";

/** What the coach reads of the deployed copy: the Coaching Framework, and what the copy was made from. Not the code, or the skills for working on it. */
const FRAMEWORK = ["CLAUDE.md", "GLOSSARY.md", "resources", "release.json"];

/**
 * In the VM from an update's first change until it has worked. A snapshot is
 * from before that, so going back to one takes the file away too.
 */
const UNFINISHED = "/var/lib/ai-running-coach-update-unfinished";

const SNAPSHOT = /^before-\d{8}T\d{6}Z$/;
const SNAPSHOTS_KEPT = 3;
/** How long the VM may take to start before it's given up on. */
const STARTING_MILLISECONDS = 3 * 60 * 1000;
/** A login that's no good stops Remote Control within this. */
const SETTLING_MILLISECONDS = 3000;

/** Puts the deployed copy's Coaching Framework, settings and Claude Code in the VM, after a snapshot. */
export async function updateVm(config: ServiceConfig): Promise<void> {
  const url = endpointAt({ host: vmAddresses(config).host, port: config.port }).href;
  if (!config.claude) throw new Problem(`Set COACH_CLAUDE in ${config.file}: the Claude Code to put in the VM.`);
  const version = claudeVersion(spawnSync(config.claude, ["--version"], { encoding: "utf8" }).stdout);
  if (!version) throw new Problem(`COACH_CLAUDE (${config.claude}) couldn't be run.`);
  const copy = release(config.app, "current");
  if (!copy) throw new Problem("Nothing is deployed yet, and the VM gets what's deployed. Run coach deploy <ref> first.");
  if (!existsSync(join(copy.folder, "service/vm"))) throw new Problem(`The deployed copy, ${copy.ref}, is from before the coach had a VM. Deploy a newer one.`);
  checkRunning();
  await waitUntilSetUp();

  const archive = archiveFor(config, copy.folder, url);

  // What an update that failed left isn't worth going back to, so it gets no
  // snapshot, and pushes out none of a VM that worked.
  if (tryIncus(inVm("test", "-e", UNFINISHED)).code === 0) {
    console.log("The last update didn't finish, so this one takes no snapshot. The one from before it stays.");
  } else {
    const snapshot = `before-${new Date().toISOString().replace(/\.\d+Z$/, "Z").replaceAll(/[-:]/g, "")}`;
    console.log(`Taking a snapshot, ${snapshot}.`);
    incus(["snapshot", "create", VM, snapshot]);
    removeOlderSnapshots();
    incus(inVm("touch", UNFINISHED));
  }

  try {
    // It fails if the service isn't there yet.
    tryIncus(inVm("systemctl", "stop", REMOTE_CONTROL));
    if (claudeInVm() !== version) {
      console.log(`Putting in Claude Code ${version}.`);
      incus(["file", "push", "--quiet", "--uid", "0", "--gid", "0", "--mode", "0755", realpathSync(config.claude), `${VM}${CLAUDE}`]);
      const its = claudeInVm();
      if (its !== version) throw new Problem(`The VM runs Claude Code ${its || "not at all"}, and not ${version}. COACH_CLAUDE must be Claude Code's own binary, as its installer puts it, for this machine's kind of processor.`);
    }
    incus(inVm("sh", "-c", `rm -rf ${PROJECT} && tar -xf - -C / && systemctl daemon-reload`), { input: archive });
    const { yes: isOn } = remoteControl("is-enabled");
    if (isOn) incus(inVm("systemctl", "restart", REMOTE_CONTROL));
    incus(inVm("rm", "-f", UNFINISHED));
    console.log(`The VM has the Coaching Framework at ${describe(copy)}.`);
    if (!isOn) console.log(`\nRemote Control isn't on yet. To log the coach in and turn it on, run:\n\n  ${config.app}/coach vm login\n`);
  } catch (error) {
    if (!(error instanceof Problem)) throw error;
    throw new Problem(`${error.message}\n\nThe VM may be half updated, and Remote Control is stopped. Put that right and update again, or go back to before the update: coach vm rollback`);
  }
}

/** Puts the VM back as it was at a snapshot: `name`, or the last one an update took, which is of a VM that worked. */
export function rollbackVm(name?: string): string {
  const snapshot = name ?? updateSnapshots().at(-1);
  if (!snapshot) throw new Problem("There's no snapshot to go back to: no update has taken one.");
  checkBehindFirewall();
  // It fails if the VM is stopped already.
  tryIncus(["stop", VM, "--timeout", "60"]);
  incus(["snapshot", "restore", VM, snapshot]);
  incus(["start", VM]);
  return snapshot;
}

/**
 * Logs the coach in, in the runner's terminal. The first time it also has
 * them answer Remote Control's questions there, and turns the service on.
 */
export async function loginVm(): Promise<void> {
  checkRunning();
  const inTerminal = (command: string) => incusInTerminal(["exec", VM, "-t", "--", "runuser", "-l", USER, "-c", command]);
  console.log("Log in with the Claude account the coach is to use. Open the link it prints on any device, and paste the code back here.\n");
  if (inTerminal(`${CLAUDE} auth login`) !== 0) throw new Problem("The login didn't work. Run coach vm login again.");

  if (!remoteControl("is-enabled").yes) {
    console.log(`\nRemote Control starts here once, to ask its questions. Answer y to trusting ${PROJECT} and to turning it on. When it says it's connected, press Ctrl+C.\n`);
    inTerminal(`cd ${PROJECT} && exec ${CLAUDE} remote-control`);
    // Where Claude Code keeps the answer.
    if (tryIncus(asCoach("grep", "-q", '"remoteDialogSeen": *true', `/home/${USER}/.claude.json`)).code !== 0) {
      throw new Problem(
        "Remote Control wasn't turned on, or Claude Code keeps the answer somewhere new. The service stays off, because it would wait for the answer forever. Run coach vm login again.\n" +
          `If you're sure you answered y: incus exec ${VM} -- systemctl enable --now ${REMOTE_CONTROL}`,
      );
    }
    incus(inVm("systemctl", "enable", REMOTE_CONTROL));
  }
  // After many failed starts the wait before the next one is long. This starts the count again.
  tryIncus(inVm("systemctl", "reset-failed", REMOTE_CONTROL));
  incus(inVm("systemctl", "restart", REMOTE_CONTROL));
  await wait(SETTLING_MILLISECONDS);
  if (!remoteControl("is-active").yes) {
    const { output } = tryIncus(inVm("journalctl", "-u", REMOTE_CONTROL, "-n", "20", "--no-pager"));
    throw new Problem(`Remote Control doesn't keep running:\n\n${output}`);
  }
  const ends = loginEnds();
  console.log(`\nThe coach is on: look for "${VM}" in Claude, on the web or your phone. ${ends ? `Its login ends on ${ends}, and it warns you a week before.` : ""}`);
}

/** Everything `coach vm update` puts in the VM but Claude Code, as an archive to unpack at its root. */
function archiveFor({ app }: ServiceConfig, copy: string, url: string): Buffer {
  const folder = mkdtempSync(join(tmpdir(), "ai-running-coach-vm-"));
  const put = (template: string, path: string, mode = 0o644) => {
    mkdirSync(join(folder, dirname(path)), { recursive: true });
    writeFileSync(join(folder, path), fillIn(readFileSync(join(copy, "service/vm", template), "utf8"), { URL: url, APP: app }));
    chmodSync(join(folder, path), mode);
    return path.slice(1);
  };
  try {
    const project = PROJECT.slice(1);
    mkdirSync(join(folder, project), { recursive: true });
    for (const name of FRAMEWORK) cpSync(join(copy, name), join(folder, project, name), { recursive: true });
    put("mcp.json", `${PROJECT}/.mcp.json`);
    const paths = [
      project,
      put("managed-settings.json", "/etc/claude-code/managed-settings.json"),
      put("login-expiry", LOGIN_EXPIRY, 0o755),
      put(REMOTE_CONTROL, `/etc/systemd/system/${REMOTE_CONTROL}`),
    ];
    const { error, status, stdout, stderr } = spawnSync(
      "tar",
      // Whatever this machine's own modes and owners are.
      ["--create", "--owner=0", "--group=0", "--numeric-owner", "--mode=u=rwX,go=rX", "--directory", folder, ...paths],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    if (error || status !== 0) throw error ?? new Error(String(stderr));
    return stdout;
  } catch (error) {
    throw new Problem(`The archive for the VM couldn't be made: ${(error as Error).message}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Waits until the VM has started and, the first time, set itself up. */
async function waitUntilSetUp(): Promise<void> {
  console.log("Waiting until the VM is ready. The first time, it installs updates, which takes a few minutes.");
  const giveUp = Date.now() + STARTING_MILLISECONDS;
  for (;;) {
    const { code, output, errors } = tryIncus(inVm("cloud-init", "status", "--wait"));
    if (code === 0) return;
    // Incus's own words while the VM is starting.
    if (/agent isn't currently running/i.test(errors) && Date.now() < giveUp) {
      await wait(2000);
      continue;
    }
    // Finished, with errors it got over, like a package mirror that was slow at first.
    if (code === 2) return console.log(`The VM's cloud-init reported errors it recovered from: ${output}`);
    throw new Problem(`The VM couldn't set itself up. Its cloud-init says: ${output || errors}\nSee: incus exec ${VM} -- cloud-init status --long`);
  }
}

const claudeInVm = () => claudeVersion(tryIncus(asCoach(CLAUDE, "--version")).output);

/** The version `claude --version` prints, or an empty string. */
const claudeVersion = (output: string | null) => /^\d+\.\d+\.\d+\S*/.exec(output ?? "")?.[0] ?? "";

/** The snapshots updates took, oldest first. */
function updateSnapshots(): string[] {
  return incus(["snapshot", "list", VM, "--format", "csv", "--columns", "n"]).split("\n").filter((name) => SNAPSHOT.test(name)).sort();
}

function removeOlderSnapshots(): void {
  for (const name of updateSnapshots().slice(0, -SNAPSHOTS_KEPT)) incus(["snapshot", "delete", VM, name]);
}
