// A stand-in for `incus`, which CI hasn't got: a made-up machine with nothing
// on it yet, kept in a folder. It knows the commands `coach vm` uses, of Incus
// and in the VM, and fails at any other. What it prints is in the shape Incus 6.0 prints.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Reply = { code?: number; output?: string };
type Vm = {
  status: "Stopped" | "Running";
  devices: Record<string, Record<string, string>>;
  snapshots: string[];
  /** What updates left on its disk: a path, and the archive it was unpacked from, if it was. */
  disk: Record<string, string>;
  /** The same for each snapshot that was taken. Restoring one brings it back. */
  snapshotDisks: Record<string, Record<string, string>>;
};
type State = {
  storage: Record<string, string[]>;
  network: Record<string, string[]>;
  profile: Record<string, string>;
  vms: Record<string, Vm>;
  /** What a command it knows in a VM replies when its text contains the key. The first that matches counts. */
  replies: [string, Reply][];
};
type Call = { args: string[]; stdin?: string };

const VM = "running-coach";
const DEVICES = {
  root: { type: "disk", path: "/", pool: "running-coach", size: "10GiB" },
  eth0: { type: "nic", network: "coachbr0", "ipv4.address": "10.231.47.2" },
};

export class Incus {
  private readonly stateFile: string;
  private readonly callsFile: string;

  constructor(private readonly folder: string, bin: string) {
    mkdirSync(folder);
    this.stateFile = join(folder, "state.json");
    this.callsFile = join(folder, "calls");
    this.write({ storage: {}, network: {}, profile: {}, vms: {}, replies: [] });
    writeFileSync(this.callsFile, "");
    const command = join(bin, "incus");
    writeFileSync(command, `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, "incus-command.mjs")}" "${folder}" "$@"\n`);
    chmodSync(command, 0o755);
  }

  get state(): State {
    return JSON.parse(readFileSync(this.stateFile, "utf8")) as State;
  }

  private write(state: State): void {
    writeFileSync(this.stateFile, JSON.stringify(state));
  }

  /** Puts the coach's VM there, running unless `changes` say otherwise. */
  haveVm(changes: Partial<Vm> = {}): void {
    this.write({ ...this.state, vms: { [VM]: { status: "Running", devices: DEVICES, snapshots: [], disk: {}, snapshotDisks: {}, ...changes } } });
  }

  /** Takes the coach's VM away. */
  haveNoVm(): void {
    this.write({ ...this.state, vms: {} });
  }

  /** From now on, a command in the VM whose text contains `text` replies this. */
  reply(text: string, reply: Reply): void {
    this.write({ ...this.state, replies: [[text, reply], ...this.state.replies] });
  }

  /** Every command so far, each as one line. */
  get calls(): string[] {
    return this.detailedCalls().map(({ args }) => args.join(" "));
  }

  /** What the last command whose text contains `text` was given on stdin, as a file. */
  stdinOf(text: string): string {
    const call = this.detailedCalls().findLast(({ args, stdin }) => stdin && args.join(" ").includes(text));
    if (!call?.stdin || !existsSync(call.stdin)) throw new Error(`No command with "${text}" was given anything.`);
    return call.stdin;
  }

  private detailedCalls(): Call[] {
    return readFileSync(this.callsFile, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line) as Call);
  }
}
