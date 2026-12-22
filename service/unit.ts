// The system service's unit: rendered from its template and the configuration.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Problem, type ServiceConfig } from "./config.ts";
import { UNIT, unitState } from "./systemd.ts";

/** Fills in the template that belongs to this copy of the code. */
export function renderUnit({ app, file, databaseFolder, documents, user, clients }: ServiceConfig): string {
  const values: Record<string, string> = {
    APP: app,
    CONFIG: file,
    DATABASEFOLDER: databaseFolder,
    DOCUMENTS: documents,
    USER: user,
    CLIENTS: clients.join(" "),
  };
  return readFileSync(join(import.meta.dirname, UNIT), "utf8").replace(/@([A-Z]+)@/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`The unit's template names @${name}@, which isn't a value it can have.`);
    return value;
  });
}

/** The unit as it's installed, or null if it isn't. */
export function installedUnit(): string | null {
  const { FragmentPath: path } = unitState(UNIT, "FragmentPath");
  return path === "" || !existsSync(path) ? null : readFileSync(path, "utf8");
}

/**
 * Writes the unit into the deployed folder, and returns the commands that put
 * it, and the deployed copy, into effect. They need root, so the runner runs them.
 */
export function writeUnit(config: ServiceConfig): string[] {
  if (!existsSync(config.app)) throw new Problem(missingApp(config));
  const unit = renderUnit(config);
  const file = join(config.app, UNIT);
  writeFileSync(file, unit);

  const installed = installedUnit();
  const restart = `sudo systemctl restart ${UNIT}`;
  if (installed === unit) return [restart];
  const install = [`sudo install -m 0644 '${file}' /etc/systemd/system/${UNIT}`, "sudo systemctl daemon-reload"];
  return installed === null ? [...install, `sudo systemctl enable --now ${UNIT}`] : [...install, restart];
}

/** What to do when COACH_APP isn't there. It's usually somewhere only root can create it. */
export const missingApp = ({ app, user }: ServiceConfig) =>
  `${app} doesn't exist. Create it: sudo install -d -o ${user} -m 0755 '${app}'`;
