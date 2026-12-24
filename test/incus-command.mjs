// The `incus` command of test/incus.ts.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [folder, ...args] = process.argv.slice(2);
const stateFile = join(folder, "state.json");
const callsFile = join(folder, "calls");
const state = JSON.parse(readFileSync(stateFile, "utf8"));

const fail = (message, code = 1) => {
  console.error(`Error: ${message}`);
  process.exit(code);
};
const save = () => writeFileSync(stateFile, JSON.stringify(state));
/** Keeps what's on stdin, for the command being recorded. */
const takeStdin = () => {
  const content = readFileSync(0);
  if (content.length === 0) return undefined;
  const file = join(folder, `stdin-${process.pid}`);
  writeFileSync(file, content);
  return file;
};
const record = (stdin) => appendFileSync(callsFile, `${JSON.stringify({ args, stdin })}\n`);
const vm = (name) => state.vms[name] ?? fail(`Failed to fetch instance "${name}" in project "default": Instance not found`);

/** The commands `coach vm` runs in the VM. Any other fails, whatever a test has it reply. */
const IN_THE_VM = [
  /^cloud-init status --wait$/,
  /^systemctl (stop|restart|enable|reset-failed|is-enabled|is-active) coach-remote-control\.service$/,
  /^journalctl -u coach-remote-control\.service -n \d+ --no-pager$/,
  /^(test -e|touch|rm -f) \/var\/lib\/ai-running-coach-update-unfinished$/,
  /^sh -c rm -rf \/srv\/coach && tar -xf - -C \/ && systemctl daemon-reload$/,
  /^runuser -l coach -c (\/usr\/local\/bin\/claude auth login|cd \/srv\/coach && exec \/usr\/local\/bin\/claude remote-control)$/,
  ...[
    /\/usr\/local\/bin\/claude --version$/,
    /\/usr\/local\/lib\/ai-running-coach\/login-expiry --date$/,
    /cat \/srv\/coach\/release\.json$/,
    /grep -q "remoteDialogSeen": \*true \/home\/coach\/\.claude\.json$/,
    /find \/srv\/coach \/etc\/claude-code .* -not -type l -writable$/,
    /sudo -n true$/,
    /timeout \d+ bash -c exec 3<>"\/dev\/tcp\/\$0\/\$1" \S+ \d+$/,
  ].map((asCoach) => new RegExp(`^runuser -u coach -- env --chdir=/ HOME=/home/coach ${asCoach.source}`)),
];

const [command, ...rest] = args;
switch (command) {
  case "storage":
  case "network":
  case "profile": {
    const [verb, name, ...values] = rest;
    const kind = state[command];
    const stdin = verb === "edit" ? takeStdin() : undefined;
    record(stdin);
    if (verb === "create") {
      if (kind[name]) fail(`The ${command} already exists`);
      kind[name] = values;
    } else if (!kind[name]) fail(`${command} not found`);
    else if (verb === "set") kind[name].push(...values);
    else if (verb === "edit") kind[name] = readFileSync(stdin, "utf8");
    else if (verb !== "show") fail(`unknown command "${verb}"`);
    save();
    break;
  }
  case "init": {
    record();
    const [image, name] = rest;
    if (state.vms[name]) fail(`Instance "${name}" already exists`);
    if (!image.startsWith("images:")) fail("unknown image");
    state.vms[name] = { status: "Stopped", devices: {}, snapshots: [], disk: {}, snapshotDisks: {} };
    save();
    break;
  }
  case "start":
  case "stop": {
    record();
    const status = command === "start" ? "Running" : "Stopped";
    const found = vm(rest[0]);
    if (found.status === status) fail(`The instance is already ${status.toLowerCase()}`);
    found.status = status;
    save();
    break;
  }
  case "snapshot": {
    const [verb, name, snapshot] = rest;
    const found = vm(name);
    record();
    if (verb === "list") for (const name of found.snapshots) console.log(name);
    else if (verb === "create") {
      found.snapshots.push(snapshot);
      found.snapshotDisks[snapshot] = found.disk;
    }
    else if (!found.snapshots.includes(snapshot)) fail("Instance snapshot not found");
    else if (verb === "delete") found.snapshots = found.snapshots.filter((name) => name !== snapshot);
    else if (verb === "restore") found.disk = found.snapshotDisks[snapshot] ?? {};
    else fail(`unknown command "${verb}"`);
    save();
    break;
  }
  case "query": {
    record();
    const name = /^\/1\.0\/instances\/([\w-]+)\?recursion=1$/.exec(rest[0])?.[1] ?? fail("not found");
    const { status, devices } = vm(name);
    console.log(JSON.stringify({ name, status, expanded_devices: devices }));
    break;
  }
  case "file": {
    record();
    if (vm(rest.at(-1).split("/")[0]).status !== "Running") fail("Instance is not running");
    break;
  }
  case "exec": {
    const words = rest.slice(rest.indexOf("--") + 1);
    const interactive = rest.includes("-t");
    const stdin = interactive || rest.includes("-n") ? undefined : takeStdin();
    record(stdin);
    const found = vm(rest.find((word) => !word.startsWith("-")));
    if (found.status !== "Running") fail("Instance is not running");
    const text = words.join(" ");
    if (!IN_THE_VM.some((known) => known.test(text))) fail(`Command not found: ${text}`, 127);
    // As far as it gets, even if it's to fail.
    if (text.includes("tar -xf")) found.disk["/srv/coach"] = stdin;
    const path = words.at(-1);
    if (text.startsWith("test -e") && !(path in found.disk)) process.exit(1);
    if (text.startsWith("touch")) found.disk[path] = "";
    if (text.startsWith("rm -f")) delete found.disk[path];
    save();
    const [, reply] = state.replies.find(([part]) => text.includes(part)) ?? [, {}];
    if (reply.output) process.stdout.write(reply.output);
    process.exit(reply.code ?? 0);
  }
  default:
    record();
    fail(`unknown command "${command}"`);
}
