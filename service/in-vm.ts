// The coach's VM from the inside: where things are in it, and how `coach vm`
// runs commands there. service/vm-update.ts puts them there.
import { Problem } from "./config.ts";
import { tryIncus } from "./incus.ts";
import { unitState } from "./systemd.ts";
import { VM, VM_UNIT, vmState } from "./vm.ts";

/** The user the coach runs as in the VM. */
export const USER = "coach";
export const PROJECT = "/srv/coach";
export const CLAUDE = "/usr/local/bin/claude";
export const LOGIN_EXPIRY = "/usr/local/lib/ai-running-coach/login-expiry";
export const REMOTE_CONTROL = "coach-remote-control.service";

/** `incus` arguments that run a command in the VM as root, or as the coach's user. */
export const inVm = (...command: string[]) => ["exec", VM, "-T", "--", ...command];
export const asCoach = (...command: string[]) => inVm("runuser", "-u", USER, "--", "env", "--chdir=/", `HOME=/home/${USER}`, ...command);

/** Whether Remote Control's service is on (`is-enabled`) or running (`is-active`), and systemd's word for how it is. */
export function remoteControl(question: "is-enabled" | "is-active"): { yes: boolean; state: string } {
  const { code, output } = tryIncus(inVm("systemctl", question, REMOTE_CONTROL));
  return { yes: code === 0, state: output };
}

/** The date the coach's login ends, or null if it can't be told. */
export function loginEnds(): string | null {
  const { code, output } = tryIncus(asCoach(LOGIN_EXPIRY, "--date"));
  return code === 0 && /^\d{4}-\d\d-\d\d$/.test(output) ? output : null;
}

/** Fails unless the VM's service is up, since only that says the firewall is loaded. */
export function checkBehindFirewall(): void {
  const { ActiveState: state } = unitState(VM_UNIT, "ActiveState");
  if (state === "active") return;
  throw new Problem(`The VM's service, which loads its firewall and starts it, is ${state || "unknown"}. coach vm create says how to install it. If it's installed: sudo systemctl restart ${VM_UNIT}`);
}

/** Fails unless the VM is running behind its firewall. */
export function checkRunning(): void {
  checkBehindFirewall();
  const vm = vmState();
  if (!vm) throw new Problem("There's no VM yet. Run coach vm create first.");
  const { status } = vm;
  if (status !== "Running") throw new Problem(`The VM is ${status.toLowerCase()}. Start it: sudo systemctl restart ${VM_UNIT}`);
}
