// The system units, the service's and the nightly backup's: rendered from their
// templates and the configuration.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LONGEST_RUN_MINUTES } from "../src/backup-state.ts";
import { Problem, type ServiceConfig } from "./config.ts";
import { BACKUP_TIMER, BACKUP_UNIT, UNIT, unitState } from "./systemd.ts";

/** Fills in the template of `unit` that belongs to this copy of the code. */
export function renderUnit({ app, file, databaseFolder, documents, user, allowed, backup }: ServiceConfig, unit = UNIT): string {
  const values: Record<string, string> = {
    APP: app,
    CONFIG: file,
    DATABASEFOLDER: databaseFolder,
    DOCUMENTS: documents,
    USER: user,
    ALLOWED: allowed.join(" "),
    ...(backup && {
      DRIVE: backup.drive,
      REPOSITORY: backup.repository,
      PASSWORDFILE: backup.passwordFile,
      RESTIC: backup.restic,
      AT: backup.at,
      MINUTES: String(LONGEST_RUN_MINUTES),
    }),
  };
  return fillIn(readFileSync(join(import.meta.dirname, unit), "utf8"), values);
}

/** Puts `values` in place of the names between @ signs in a template. */
export function fillIn(template: string, values: Record<string, string>): string {
  return template.replace(/@([A-Z]+)@/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`The template names @${name}@, which isn't a value it can have.`);
    return value;
  });
}

/** `unit` as it's installed, or null if it isn't. */
export function installedUnit(unit = UNIT): string | null {
  const { FragmentPath: path } = unitState(unit, "FragmentPath");
  return path === "" || !existsSync(path) ? null : readFileSync(path, "utf8");
}

/**
 * Writes the units into the deployed folder, and returns the commands that put
 * them, and the deployed copy, into effect. They need root, so the runner runs them.
 */
export function writeUnit(config: ServiceConfig): string[] {
  if (!existsSync(config.app)) throw new Problem(missingApp(config));
  const unit = renderUnit(config);
  const file = join(config.app, UNIT);
  writeFileSync(file, unit);

  const installed = installedUnit();
  const restart = `sudo systemctl restart ${UNIT}`;
  if (installed === unit) return [restart, ...writeBackupUnits(config)];
  const install = [`sudo install -m 0644 '${file}' /etc/systemd/system/${UNIT}`, "sudo systemctl daemon-reload"];
  return [...install, installed === null ? `sudo systemctl enable --now ${UNIT}` : restart, ...writeBackupUnits(config)];
}

/** The same for the backup's units, or how to remove them if the configuration has no backup. The job itself needs no restart: each run is a new one. */
function writeBackupUnits(config: ServiceConfig): string[] {
  if (!config.backup) return removeBackupUnits();
  const timer = installedUnit(BACKUP_TIMER);
  const changed = [BACKUP_UNIT, BACKUP_TIMER].filter((name) => {
    const unit = renderUnit(config, name);
    writeFileSync(join(config.app, name), unit);
    return installedUnit(name) !== unit;
  });
  if (changed.length === 0) return [];
  return [
    ...changed.map((name) => `sudo install -m 0644 '${join(config.app, name)}' /etc/systemd/system/${name}`),
    "sudo systemctl daemon-reload",
    ...(timer === null
      ? [`sudo systemctl enable --now ${BACKUP_TIMER}`]
      : changed.includes(BACKUP_TIMER)
        ? [`sudo systemctl restart ${BACKUP_TIMER}`]
        : []),
  ];
}

/** The commands that remove the backup's units, if they're installed. Left there, the job would fail every night. */
function removeBackupUnits(): string[] {
  const installed = [BACKUP_UNIT, BACKUP_TIMER].filter((name) => installedUnit(name) !== null);
  if (installed.length === 0) return [];
  return [
    ...(installed.includes(BACKUP_TIMER) ? [`sudo systemctl disable --now ${BACKUP_TIMER}`] : []),
    `sudo rm ${installed.map((name) => `/etc/systemd/system/${name}`).join(" ")}`,
    "sudo systemctl daemon-reload",
  ];
}

/** What to do when COACH_APP isn't there. It's usually somewhere only root can create it. */
export const missingApp = ({ app, user }: ServiceConfig) =>
  `${app} doesn't exist. Create it: sudo install -d -o ${user} -m 0755 '${app}'`;
