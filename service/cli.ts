// `coach`: deploys the server to the runner's home server and looks after it
// there (docs/home-server.md). It never runs anything as root by itself: where
// that's needed it prints the command, or runs `sudo`, which asks.
//
// It runs on Node alone, with no build and no dependencies installed, because
// its first job is to install them. So its imports name `.ts` files.
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULT_CONFIG_FILE, Problem, readServiceConfig, type ServiceConfig } from "./config.ts";
import { checkApp, deploy, release, rollback } from "./releases.ts";
import { runFenced } from "./fence.ts";
import { backUp } from "./backup.ts";
import { restore } from "./restore.ts";
import { withServer } from "./server.ts";
import { reportStatus } from "./status.ts";
import { writeUnit } from "./unit.ts";
import { createVm } from "./vm.ts";
import { proveVmFence } from "./vm-fence.ts";
import { reportVmStatus } from "./vm-status.ts";
import { loginVm, rollbackVm, updateVm } from "./vm-update.ts";

const USAGE = `Usage: coach <command> [--config <file>]

  deploy <ref>     deploy a copy of the server at a branch, tag or commit
  rollback         go back to the previous copy
  unit             render the system service's unit, and say how to install it
  status           say whether the service, its stores and the vault's sync are all right
  tools            list the tools an MCP client gets from the installed server
  fence            prove on this machine that the service's fence holds, and the backup's
  backup           back up the database and the documents once. The nightly timer runs it
  restore <folder> restore a backup into a new folder, and compare it with the service
  run -- <script>  run a script of the deployed copy, with its arguments, under the
                   service's fence, while the service is stopped

  vm create        make the coach's VM and its firewall, and say how to start them
  vm update        put what's deployed in the VM, after a snapshot
  vm login         log the coach in, and the first time turn Remote Control on
  vm status        say whether the VM and the coach in it are all right
  vm fence [<address>:<port>...]
                   prove what the VM can and can't reach. It mustn't reach what you name
  vm rollback [<snapshot>]
                   put the VM back as it was before the last update

  --snapshot <id>  for restore: which backup, if not the latest
  --read <path>    for run: something else the script may read. Can be repeated
  --print          for fence and run: print the command instead of running it
  --config <file>  the configuration, if it isn't ${DEFAULT_CONFIG_FILE}`;

try {
  process.exitCode = await main();
} catch (error) {
  if (!(error instanceof Problem)) throw error;
  console.error(error.message);
  process.exitCode = 1;
}

async function main(): Promise<number> {
  const { command, args, options } = readCommand();
  if (options.help || command === undefined) return usage(options.help ? 0 : 2);
  const config = readServiceConfig(options.config ?? DEFAULT_CONFIG_FILE);

  switch (command) {
    case "deploy": {
      const [ref] = args;
      if (ref === undefined || args.length > 1) return usage(2);
      checkApp(config);
      const isNew = deploy(config, ref);
      const { commit } = release(config.app, "current")!;
      console.log(isNew ? `Deployed ${ref} (${commit}).\n` : `${ref} (${commit}) was already deployed.\n`);
      return unitOfCurrentCopy(config);
    }
    case "rollback": {
      if (args.length > 0) return usage(2);
      rollback(config.app);
      const { ref, commit } = release(config.app, "current")!;
      console.log(`Back at ${ref} (${commit}).\n`);
      return unitOfCurrentCopy(config);
    }
    case "unit": {
      if (args.length > 0) return usage(2);
      sayNext(writeUnit(config));
      return 0;
    }
    case "status": {
      if (args.length > 0) return usage(2);
      return (await reportStatus(config)) ? 0 : 1;
    }
    case "tools": {
      if (args.length > 0) return usage(2);
      const tools = await withServer(config, (server) => server.tools());
      console.log(`${tools.join("\n")}\n\n${tools.length} tools`);
      return tools.length > 0 ? 0 : 1;
    }
    case "fence": {
      if (args.length > 0) return usage(2);
      const how = { besideService: true, print: options.print };
      const code = runFenced(config, ["service/probe.ts"], how);
      return code !== 0 || !config.backup ? code : runFenced(config, ["service/probe.ts", "backup"], { ...how, backup: true });
    }
    case "backup": {
      if (args.length > 0) return usage(2);
      await backUp(config);
      return 0;
    }
    case "restore": {
      const [folder] = args;
      if (folder === undefined || args.length > 1) return usage(2);
      return (await restore(config, folder, options.snapshot)) ? 0 : 1;
    }
    case "run": {
      if (args.length === 0) return usage(2);
      return runFenced(config, args, { read: options.read, print: options.print });
    }
    case "vm":
      return vm(config, args);
    default:
      return usage(2);
  }
}

/** `coach vm`: the coach's VM. */
async function vm(config: ServiceConfig, [command, ...args]: string[]): Promise<number> {
  switch (command) {
    case "create": {
      if (args.length > 0) return usage(2);
      sayNext(createVm(config));
      return 0;
    }
    case "update": {
      if (args.length > 0) return usage(2);
      await updateVm(config);
      return 0;
    }
    case "rollback": {
      if (args.length > 1) return usage(2);
      console.log(`The VM is back at ${rollbackVm(args[0])}. If the coach doesn't answer, its login may have changed since: coach vm login`);
      return 0;
    }
    case "login": {
      if (args.length > 0) return usage(2);
      await loginVm();
      return 0;
    }
    case "status": {
      if (args.length > 0) return usage(2);
      return reportVmStatus(config) ? 0 : 1;
    }
    case "fence":
      return proveVmFence(config, args);
    default:
      return usage(2);
  }
}

/** `coach unit` as the current copy does it: the unit's template belongs to the code it runs. */
function unitOfCurrentCopy({ app, file, claude }: ServiceConfig): number {
  const code = spawnSync(join(app, "coach"), ["unit", "--config", file], { stdio: "inherit" }).status ?? 1;
  // Its Coaching Framework names the server's tools, so the two go together.
  if (code === 0 && claude) console.log("Then bring the coach's VM up to date: coach vm update");
  return code;
}

function readCommand() {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: {
        config: { type: "string" },
        help: { type: "boolean", short: "h" },
        print: { type: "boolean" },
        read: { type: "string", multiple: true },
        snapshot: { type: "string" },
      },
    });
    const [command, ...args] = positionals;
    return { command, args, options: values };
  } catch (error) {
    throw new Problem(`${(error as Error).message}\n\n${USAGE}`);
  }
}

function usage(code: number): number {
  (code === 0 ? console.log : console.error)(USAGE);
  return code;
}

function sayNext(commands: string[]): void {
  console.log(`To put it into effect, run:\n\n${commands.map((command) => `  ${command}\n`).join("")}`);
}
