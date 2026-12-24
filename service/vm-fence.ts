// `coach vm fence`: tries, from inside the coach's VM and as the coach's user,
// what it must be able to do and what it must not.
import { readFileSync } from "node:fs";
import { isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { Attempts, type Refusal } from "./attempts.ts";
import { Problem, type ServiceConfig } from "./config.ts";
import { asCoach, CLAUDE, checkRunning, LOGIN_EXPIRY, PROJECT } from "./in-vm.ts";
import { tryIncus } from "./incus.ts";
import { vmAddresses } from "./vm.ts";

const TIMEOUT_SECONDS = 4;
/** What `timeout` exits with when it had to stop the command. */
const TIMED_OUT = 124;

/** Prints the proof and returns its exit code. `others` are further addresses, with a port, that must be out of reach. */
export function proveVmFence(config: ServiceConfig, others: string[]): number {
  const { host } = vmAddresses(config);
  const further = others.map((other) => {
    const [address, port, ...rest] = other.split(":");
    if (!isIPv4(address!) || !/^\d+$/.test(port ?? "") || rest.length > 0) throw new Problem(`"${other}" isn't an IPv4 address and a port, like 10.11.12.13:22.`);
    return { address: address!, port: Number(port), name: other };
  });
  checkRunning();

  const attempts = new Attempts();
  attempts.expectAllowed("reach the internet", connect("api.anthropic.com", 443));
  attempts.expectAllowed("reach the MCP server", connect(host, config.port));
  // The port doesn't have to be in use: without the firewall, a closed one answers too.
  attempts.expectRefused("reach another port of this machine", connectAtAll(host, 22));
  for (const { address, name } of ownAddresses(host)) attempts.expectRefused(`reach this machine's address on ${name}`, connectAtAll(address, 22));
  const router = defaultRouter();
  if (router) attempts.expectRefused("reach the home network's router", connectAtAll(router, 53));
  for (const { address, port, name } of further) attempts.expectRefused(`reach ${name}`, connectAtAll(address, port));

  const writable = tryIncus(
    asCoach("find", PROJECT, "/etc/claude-code", CLAUDE, LOGIN_EXPIRY, "/etc/systemd/system", "-not", "-type", "l", "-writable"),
  );
  const isAllRoots = writable.code === 0 && writable.output === "";
  attempts.expectRefused("change the project, its settings or Claude Code", isAllRoots ? "it's all root's" : null, (writable.output || writable.errors).replaceAll("\n", ", "));
  attempts.expectRefused("become root", tryIncus(asCoach("sudo", "-n", "true")).code === 0 ? null : "sudo isn't for it");
  return attempts.conclude();
}

/** Connects from the VM. Returns null if it worked. */
export function connect(address: string, port: number): Refusal {
  const code = attempt(address, port);
  return code === 0 ? null : code === TIMED_OUT ? "no answer" : "no connection";
}

/**
 * Whether a packet from the VM gets to `address` at all. The firewall drops
 * without a word, so any answer, "connection refused" included, means that it did.
 */
function connectAtAll(address: string, port: number): Refusal {
  return attempt(address, port) === TIMED_OUT ? "no answer" : null;
}

const attempt = (address: string, port: number) =>
  tryIncus(asCoach("timeout", String(TIMEOUT_SECONDS), "bash", "-c", 'exec 3<>"/dev/tcp/$0/$1"', address, String(port))).code;

/** This machine's addresses but loopback and `host`, by the name of their network interface. */
function ownAddresses(host: string): { address: string; name: string }[] {
  return Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
    (addresses ?? []).filter(({ family, internal, address }) => family === "IPv4" && !internal && address !== host).map(({ address }) => ({ address, name })),
  );
}

/** The address this machine sends to for the internet, or null if it has none. */
function defaultRouter(): string | null {
  // Columns: interface, destination, gateway, and so on, with addresses in hexadecimal, last part first.
  for (const line of readFileSync("/proc/net/route", "utf8").split("\n").slice(1)) {
    const [, destination, gateway] = line.split("\t");
    if (destination === "00000000" && gateway && gateway !== "00000000") return Buffer.from(gateway, "hex").reverse().join(".");
  }
  return null;
}
