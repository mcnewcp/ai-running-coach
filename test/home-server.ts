// A made-up home server in a temporary folder, for testing `coach`
// (service/cli.ts) as the runner runs it: a process of its own. What it calls
// on a real machine and CI hasn't got, systemd, sudo and Incus, are stand-ins on
// its PATH. Their output is copied from a real systemd.
import { spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Incus } from "./incus";
import { temporaryFolder } from "./temporary-folder";

const REPO = join(import.meta.dirname, "..");

type Settings = Record<string, string | undefined>;
export type Outcome = { code: number | null; output: string };

export class HomeServer {
  readonly folder = temporaryFolder("home-server");
  readonly home = join(this.folder, "home");
  readonly app = join(this.folder, "opt/coach");
  readonly databaseFolder = join(this.home, "database");
  readonly vault = join(this.home, "My Vault");
  readonly documents = join(this.vault, "Coach Folder");
  readonly configFile = join(this.home, "coach.conf");
  /** Where the runner would install the unit. */
  readonly installedUnit = join(this.folder, "installed.service");
  /** Settings for a nightly backup, which the server has none of unless a test gives it these. */
  readonly backup = {
    COACH_BACKUP_DRIVE: "/mnt/drive",
    COACH_BACKUP_REPOSITORY: "/mnt/drive/coach",
    COACH_BACKUP_PASSWORD_FILE: join(this.home, "restic.password"),
    COACH_RESTIC: "/usr/bin/restic",
  };
  private readonly bin = join(this.folder, "bin");
  readonly incus: Incus;

  constructor(settings: Settings = {}) {
    for (const folder of [this.app, this.documents, this.bin]) mkdirSync(folder, { recursive: true });
    mkdirSync(this.databaseFolder, { mode: 0o700 });
    // Wrappers, so that a deployed copy doesn't take 120 MB.
    this.command("node", `exec "${process.execPath}" "$@"`);
    this.command("npm", `PATH="${process.env.PATH}" exec npm "$@"`);
    this.command("claude", 'echo "2.1.0 (Claude Code)"');
    // As for a unit that isn't installed.
    this.systemd("ai-running-coach.service", { LoadState: "not-found", ActiveState: "inactive", MainPID: "0" });
    this.command("systemctl", `for unit; do :; done; cat "${this.bin}/$unit" 2>/dev/null || echo LoadState=not-found`);
    this.command("sudo", `printf '%s\\n' "$@" > "${this.folder}/sudo"`);
    this.incus = new Incus(join(this.folder, "incus"), this.bin);
    this.configure(settings);
  }

  /** Writes the configuration file, with `settings` over the usual ones. Undefined leaves one out. */
  configure(settings: Settings): void {
    const all: Settings = {
      COACH_USER: "runner",
      COACH_APP: this.app,
      COACH_NODE: join(this.bin, "node"),
      COACH_CLAUDE: join(this.bin, "claude"),
      COACH_REPOSITORY: join(this.folder, "repository"),
      COACH_DATABASE: join(this.databaseFolder, "record.sqlite"),
      COACH_DOCUMENTS: this.documents,
      COACH_HOST: "127.0.0.1",
      COACH_PORT: "8787",
      ...settings,
    };
    const lines = Object.entries(all).flatMap(([name, value]) => (value === undefined ? [] : [`${name}="${value}"\n`]));
    writeFileSync(this.configFile, lines.join(""));
  }

  /** What systemd says about `unit` from now on. */
  systemd(unit: string, properties: Record<string, string>): void {
    const lines = Object.entries(properties).map(([name, value]) => `${name}=${value}\n`);
    writeFileSync(join(this.bin, unit), lines.join(""));
  }

  /** Runs `coach` from this checkout, or from `program` if given. */
  coach([command, ...args]: string[], program = [process.execPath, join(REPO, "service/cli.ts")]): Promise<Outcome> {
    return this.run([...program, command!, "--config", this.configFile, ...args]);
  }

  /** Runs any command as the runner. */
  run([command, ...args]: string[]): Promise<Outcome> {
    const child = spawn(command!, args, {
      env: { PATH: `${this.bin}:${process.env.PATH}`, HOME: this.home },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (output += String(chunk)));
    return new Promise((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolve({ code, output }));
    });
  }

  /** The arguments of the last command run with sudo. */
  lastSudo(): string[] {
    return readFileSync(join(this.folder, "sudo"), "utf8").trimEnd().split("\n");
  }

  private command(name: string, script: string): void {
    writeFileSync(join(this.bin, name), `#!/bin/sh\n${script}\n`);
    chmodSync(join(this.bin, name), 0o755);
  }
}

/** A home server that goes when the test finishes. */
export const homeServer = (settings?: Settings): HomeServer => new HomeServer(settings);
