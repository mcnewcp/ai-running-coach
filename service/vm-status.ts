// `coach vm status`: whether the coach's VM is up behind its firewall, with
// what's deployed in it, and how long its login still lasts.
import { existsSync, readFileSync } from "node:fs";
import type { ServiceConfig } from "./config.ts";
import { asCoach, loginEnds, PROJECT, REMOTE_CONTROL, remoteControl } from "./in-vm.ts";
import { tryIncus } from "./incus.ts";
import { describe, release } from "./releases.ts";
import { type Check, printChecks } from "./status.ts";
import { unitState } from "./systemd.ts";
import { installedUnit } from "./unit.ts";
import { connect } from "./vm-fence.ts";
import { BRIDGE, renderHostFile, VM, VM_UNIT, vmAddresses, vmState } from "./vm.ts";

const DAY_MILLISECONDS = 24 * 60 * 60 * 1000;
/** As the coach's own warning has it (service/vm/login-expiry). */
const WARNING_DAYS = 7;

/** Prints the report, and returns whether all is well. */
export function reportVmStatus(config: ServiceConfig): boolean {
  const vm = vmState();
  const isRunning = vm?.status === "Running";
  return printChecks([
    checkVm(vm?.status),
    checkFirewall(config),
    ...(vm ? [checkShares(vm.expanded_devices)] : []),
    ...(isRunning ? [checkFramework(config), checkServer(config), checkRemoteControl(), checkLogin()] : []),
  ]);
}

function checkVm(status: string | undefined): Check {
  const name = "VM";
  if (!status) return { name, ok: false, detail: "there's none: coach vm create" };
  if (status !== "Running") return { name, ok: false, detail: `${status.toLowerCase()}: sudo systemctl restart ${VM_UNIT}` };
  return unitState(VM_UNIT, "UnitFileState").UnitFileState === "enabled"
    ? { name, ok: true, detail: "running, starts at boot" }
    : { name, ok: false, detail: `running, but it doesn't start at boot: sudo systemctl enable ${VM_UNIT}` };
}

function checkFirewall(config: ServiceConfig): Check {
  const name = "Firewall";
  const { ActiveState: state, ExecReload: reload } = unitState(VM_UNIT, "ActiveState", "ExecReload");
  const unit = installedUnit(VM_UNIT);
  // The rules file the unit loads. For the unit as rendered that's always INSTALLED.firewall.path,
  // but the tests can't install anything there, so it's read from what systemd says.
  const rules = /-f (\S+)/.exec(reload)?.[1];
  const isCurrent = unit === renderHostFile(config, "unit") && rules && existsSync(rules) && readFileSync(rules, "utf8") === renderHostFile(config, "firewall");
  if (!isCurrent) return { name, ok: false, detail: "not installed as the configuration and the deployed copy give it: coach vm create says how" };
  if (state !== "active") return { name, ok: false, detail: `the service that loads it is ${state}: sudo systemctl restart ${VM_UNIT}` };
  return { name, ok: true, detail: "loaded when the VM's service started, as the configuration gives it. coach vm fence tries it" };
}

/** The VM may have a disk and a network of its own, and nothing else. */
function checkShares(devices: Record<string, Record<string, string>>): Check {
  const name = "Shares";
  const others = Object.entries(devices).filter(
    ([, { type, source, pool, network }]) => !(type === "disk" && !source && pool === VM) && !(type === "nic" && network === BRIDGE),
  );
  return others.length === 0
    ? { name, ok: true, detail: "nothing with this machine" }
    : { name, ok: false, detail: `it has more than its own disk and network: ${others.map(([device]) => device).join(", ")}` };
}

function checkFramework({ app }: ServiceConfig): Check {
  const name = "Framework";
  const { code, output } = tryIncus(asCoach("cat", `${PROJECT}/release.json`));
  if (code !== 0) return { name, ok: false, detail: "none: coach vm update" };
  const origin = JSON.parse(output) as { ref: string; commit: string };
  const its = describe(origin);
  return release(app, "current")?.commit === origin.commit
    ? { name, ok: true, detail: its }
    : { name, ok: false, detail: `${its}, which isn't what's deployed: coach vm update` };
}

function checkServer(config: ServiceConfig): Check {
  const refusal = connect(vmAddresses(config).host, config.port);
  return { name: "Server", ok: refusal === null, detail: refusal === null ? "in reach of the VM" : `out of the VM's reach (${refusal}): see coach status` };
}

function checkRemoteControl(): Check {
  const name = "Remote";
  if (!remoteControl("is-enabled").yes) return { name, ok: false, detail: "off: coach vm login" };
  const { yes: isRunning, state } = remoteControl("is-active");
  return isRunning
    ? { name, ok: true, detail: "running, starts with the VM" }
    : { name, ok: false, detail: `${state}, ${state === "activating" ? "because it doesn't stay up, and keeps trying" : "and not running"}: see incus exec ${VM} -- journalctl -u ${REMOTE_CONTROL}` };
}

function checkLogin(): Check {
  const name = "Login";
  const ends = loginEnds();
  if (!ends) return { name, ok: false, detail: "none, or when it ends can't be told: coach vm login" };
  return Date.parse(ends) - Date.now() > WARNING_DAYS * DAY_MILLISECONDS
    ? { name, ok: true, detail: `ends on ${ends}` }
    : { name, ok: false, detail: `ends on ${ends}: coach vm login` };
}
