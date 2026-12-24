// The coach's VM (docs/home-server.md, "The coach's VM"): what it's made of,
// on this machine.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { BlockList, isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { Problem, type ServiceConfig } from "./config.ts";
import { incus, tryIncus } from "./incus.ts";
import { unitState } from "./systemd.ts";
import { fillIn, missingApp } from "./unit.ts";

/**
 * The VM's name, and its storage pool's and its profile's. It's also the VM's
 * hostname, which is what the runner sees in Claude's list of sessions.
 */
export const VM = "running-coach";
/** The VM's own network, a bridge on this machine. */
export const BRIDGE = "coachbr0";
export const VM_UNIT = "ai-running-coach-vm.service";
const IMAGE = "images:ubuntu/26.04/cloud";
/** Room for the VM's disk and the changes since each snapshot. It takes only what's used. */
const POOL_SIZE = "30GiB";
/** Public resolvers, so that the VM needs nothing of this machine's. Its own would answer for the private network's names too. */
const RESOLVERS = "9.9.9.9,1.1.1.1";

/** The two files the runner installs as root, and where. */
export const INSTALLED = {
  firewall: { template: "vm/firewall.nft", rendered: "ai-running-coach-vm.nft", path: "/etc/ai-running-coach/vm.nft" },
  unit: { template: VM_UNIT, rendered: VM_UNIT, path: `/etc/systemd/system/${VM_UNIT}` },
} as const;

/** The server's address on the VM's network, and the VM's. */
type Addresses = { host: string; vm: string };

const PRIVATE = new BlockList();
PRIVATE.addSubnet("10.0.0.0", 8);
PRIVATE.addSubnet("172.16.0.0", 12);
PRIVATE.addSubnet("192.168.0.0", 16);

/** The addresses the configuration gives. Fails if they don't make a network of the VM's own. */
export function vmAddresses({ host, clients }: ServiceConfig): Addresses {
  if (!isIPv4(host) || !PRIVATE.check(host)) {
    throw new Problem(`COACH_HOST is ${host}. For a VM it must be a private IPv4 address that nothing else uses, like 10.11.12.1: it becomes this machine's address on the VM's network.`);
  }
  if (isNetworkOrBroadcast(host)) throw new Problem(`COACH_HOST is ${host}, which no machine on ${network(host)}.0/24 can have. Take one between .1 and .254.`);
  const [vm, ...others] = clients;
  if (vm === undefined || others.length > 0 || !isIPv4(vm)) {
    throw new Problem("COACH_CLIENTS must be one IPv4 address, the VM's.");
  }
  if (network(vm) !== network(host) || vm === host || isNetworkOrBroadcast(vm)) {
    throw new Problem(`COACH_CLIENTS is ${vm}. The VM's address must be another one on ${network(host)}.0/24, COACH_HOST's network.`);
  }
  return { host, vm };
}

/** The first three parts of an address: which /24 it's on. */
const network = (address: string) => address.split(".").slice(0, 3).join(".");

/** Whether an address is its /24's first or last, which stand for the network and for everyone on it. */
const isNetworkOrBroadcast = (address: string) => /\.(0|255)$/.test(address);

/** Fails if this machine is on a network that overlaps the VM's, which would cut it off from that one. */
function checkFree({ host }: Addresses): void {
  const wanted = new BlockList();
  wanted.addSubnet(host, 24);
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    if (name === BRIDGE) continue;
    for (const { family, address, cidr } of addresses ?? []) {
      if (family !== "IPv4") continue;
      const its = new BlockList();
      its.addSubnet(address, Number(cidr?.split("/")[1] ?? 32));
      if (wanted.check(address) || its.check(host)) {
        throw new Problem(`COACH_HOST is ${host}, but this machine is already on that network, through ${name}. Choose another.`);
      }
    }
  }
}

/**
 * Makes the VM, stopped, with everything it needs. What's there already is
 * brought up to date with the configuration. Returns the commands that load
 * its firewall and start it, which need root.
 */
export function createVm(config: ServiceConfig): string[] {
  const addresses = vmAddresses(config);
  checkFree(addresses);
  if (!existsSync(config.app)) throw new Problem(missingApp(config));

  const isThere = (kind: string, name: string) => tryIncus([kind, "show", name]).code === 0;
  if (!isThere("storage", VM)) {
    console.log("Creating the VM's storage.");
    incus(["storage", "create", VM, "btrfs", `size=${POOL_SIZE}`]);
  }
  const settings = [
    `ipv4.address=${addresses.host}/24`,
    "ipv4.nat=true",
    "ipv6.address=none",
    // DHCP only, and no DNS server on this machine.
    `raw.dnsmasq=port=0\ndhcp-option=option:dns-server,${RESOLVERS}`,
  ];
  if (!isThere("network", BRIDGE)) {
    console.log("Creating the VM's network.");
    incus(["network", "create", BRIDGE, "--type=bridge", ...settings]);
  } else {
    incus(["network", "set", BRIDGE, ...settings]);
  }
  if (!isThere("profile", VM)) incus(["profile", "create", VM]);
  const { timeZone } = Intl.DateTimeFormat().resolvedOptions();
  incus(["profile", "edit", VM], {
    input: fillIn(readFileSync(join(import.meta.dirname, "vm/profile.yaml"), "utf8"), { VM: addresses.vm, TIMEZONE: timeZone }),
  });
  if (!vmState()) {
    console.log("Creating the VM. The first time, this downloads its image.");
    incus(["init", IMAGE, VM, "--vm", "--profile", VM]);
  }
  return writeHostFiles(config, addresses);
}

type VmState = {
  /** `Running`, `Stopped` and so on. */
  status: string;
  /** Its devices, its profile's included. */
  expanded_devices: Record<string, Record<string, string>>;
};

/** What Incus says about the VM, or null if there's none. */
export function vmState(): VmState | null {
  const { code, output, errors } = tryIncus(["query", `/1.0/instances/${VM}?recursion=1`]);
  if (code === 0) return JSON.parse(output) as VmState;
  if (/not found/i.test(errors)) return null;
  throw new Problem(`Incus couldn't be asked about the VM: ${errors || output}`);
}

/** A file the runner installs, as the configuration gives it. */
export function renderHostFile(config: ServiceConfig, file: keyof typeof INSTALLED): string {
  const { host, vm } = vmAddresses(config);
  const template = readFileSync(join(import.meta.dirname, INSTALLED[file].template), "utf8");
  return fillIn(template, { HOST: host, VM: vm, PORT: String(config.port) });
}

/** Writes the files the runner installs into the deployed folder, and returns the commands that put them into effect. */
function writeHostFiles(config: ServiceConfig, { host, vm }: Addresses): string[] {
  const install = (Object.keys(INSTALLED) as (keyof typeof INSTALLED)[]).map((file) => {
    const { rendered, path } = INSTALLED[file];
    writeFileSync(join(config.app, rendered), renderHostFile(config, file));
    return `sudo install -D -m 0644 '${join(config.app, rendered)}' ${path}`;
  });
  const { ActiveState: state } = unitState(VM_UNIT, "ActiveState");
  return [
    ...install,
    "sudo systemctl daemon-reload",
    `sudo ufw allow in on ${BRIDGE} to any port 67 proto udp`,
    `sudo ufw allow in on ${BRIDGE} from ${vm} to ${host} port ${config.port} proto tcp`,
    `sudo ufw route allow in on ${BRIDGE}`,
    state === "active" ? `sudo systemctl restart ${VM_UNIT}` : `sudo systemctl enable --now ${VM_UNIT}`,
  ];
}
