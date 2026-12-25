// One-off commands under the service's own fence. Each is a transient unit
// with the lines of the installed unit that make the fence, so what holds for
// one holds for the other.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { checkedPath, Problem, type ServiceConfig } from "./config.ts";
import { BACKUP_UNIT, UNIT, unitState } from "./systemd.ts";
import { installedUnit } from "./unit.ts";

/** The lines of the unit's [Service] section that are about running the server, and not the fence. */
const NOT_THE_FENCE = /^(Type|Exec\w+|Restart\w*|KillMode|Timeout\w+|SyslogIdentifier)=/;

type Options = {
  /** Paths the command may read besides what the service sees. */
  read?: string[];
  /** Whether it can run while the service does. */
  besideService?: boolean;
  /** Whether it's the nightly backup's fence, and not the service's. */
  backup?: boolean;
  /** Print the command instead of running it. */
  print?: boolean;
};

/**
 * Runs a script of the deployed copy as the server itself is run: the same
 * user, places, limits and environment. Returns its exit code.
 */
export function runFenced(config: ServiceConfig, script: string[], { read = [], besideService, backup, print }: Options): number {
  const name = backup ? BACKUP_UNIT : UNIT;
  const unit = installedUnit(name);
  if (unit === null) throw new Problem(`${name} isn't installed, and the fence is the installed unit's. coach unit says how to install it.`);
  if (!besideService && !print) checkStopped();

  const properties = [
    ...fenceOf(unit),
    ...read.map((path) => {
      if (!existsSync(path)) throw new Problem(`There's nothing at ${path} to read.`);
      return `BindReadOnlyPaths="${checkedPath("--read", path)}"`;
    }),
  ];
  const command = [
    "sudo",
    "systemd-run",
    // One at a time: a second one fails, because the name is taken.
    `--unit=ai-running-coach-${besideService ? "fence" : "run"}`,
    "--quiet",
    "--collect",
    "--wait",
    "--pty",
    "--pipe",
    "--service-type=exec",
    "--expand-environment=no",
    ...properties.map((property) => `--property=${property}`),
    "--",
    join(config.app, "current/node"),
    `--env-file=${config.file}`,
    "--import",
    "tsx",
    ...script,
  ];
  if (print) {
    console.log(command.map(quoted).join(" "));
    return 0;
  }
  const { error, status } = spawnSync(command[0]!, command.slice(1), { stdio: "inherit" });
  if (error) throw new Problem(`sudo couldn't be run: ${error.message}`);
  return status ?? 1;
}

/** Fails unless the service is stopped, and staying so. */
function checkStopped(): void {
  const { ActiveState: state } = unitState(UNIT, "ActiveState");
  if (state === "inactive" || state === "failed") return;
  throw new Problem(
    `The service is ${state}, and nothing else may use its stores meanwhile. Stop it first: sudo systemctl stop ${UNIT}\n` +
      `Start it again afterwards: sudo systemctl start ${UNIT}`,
  );
}

/** The lines of a unit that make its fence, as properties for systemd-run. */
function fenceOf(unit: string): string[] {
  const service = unit.split(/^\[Service\]$/m)[1]?.split(/^\[/m)[0] ?? "";
  const lines = service.split("\n").map((line) => line.trim()).filter((line) => /^\w+=/.test(line) && !NOT_THE_FENCE.test(line));
  return lines.flatMap(oneAddressEach);
}

/**
 * A line with a list of addresses as a line for each. systemd-run reads a name
 * like localhost only when it's the whole value, though a unit file may have it
 * in a list. The lines add up to the same list.
 */
function oneAddressEach(line: string): string[] {
  const [, name, addresses] = /^(IPAddress(?:Allow|Deny))=(.*)$/.exec(line) ?? [];
  return name === undefined ? [line] : addresses!.split(/\s+/).map((address) => `${name}=${address}`);
}

/** An argument as a shell takes it. */
const quoted = (argument: string) => (/^[\w@%+=:,./-]+$/.test(argument) ? argument : `'${argument.replaceAll("'", `'\\''`)}'`);
