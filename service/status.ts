// `coach status`: whether the service is running what's deployed, with its
// stores in reach. It never prints anything from the Athlete Record.
import { statSync } from "node:fs";
import { setTimeout as wait } from "node:timers/promises";
import { Problem, type ServiceConfig } from "./config.ts";
import { release } from "./releases.ts";
import { withServer } from "./server.ts";
import { UNIT, unitState } from "./systemd.ts";
import { installedUnit, renderUnit } from "./unit.ts";

/** How long after systemd counts the service as started it may take to answer. */
const STARTING_MILLISECONDS = 5000;

/** One line of the report. `ok` is null for something that wasn't checked. */
type Check = { name: string; ok: boolean | null; detail: string };

/** Prints the report, and returns whether all is well. */
export async function reportStatus(config: ServiceConfig): Promise<boolean> {
  const service = unitState(UNIT, "LoadState", "ActiveState", "SubState", "UnitFileState", "DropInPaths", "NeedDaemonReload", "MainPID", "ExecMainStartTimestamp");
  // Whole seconds, like systemd's own times.
  const started = service.ActiveState === "active" ? Number(service.ExecMainStartTimestamp.replace("@", "")) : null;
  const changedSinceStart = (time: Date) => started !== null && Math.floor(time.getTime() / 1000) > started;

  const checks = [
    checkService(service, started),
    checkDeployed(config, changedSinceStart),
    checkUnit(config, service, changedSinceStart),
    ...(await checkStores(config, service.MainPID, started)),
    checkSync(config),
  ];
  for (const { name, ok, detail } of checks) {
    console.log(`${ok === null ? "-" : ok ? "✓" : "✗"} ${name.padEnd(10)}  ${detail}`);
  }
  return checks.every(({ ok }) => ok !== false);
}

function checkService(service: Record<"LoadState" | "ActiveState" | "SubState" | "UnitFileState", string>, started: number | null): Check {
  const name = "Service";
  if (service.LoadState === "not-found") return { name, ok: false, detail: "not installed" };
  if (started === null) return { name, ok: false, detail: `${service.ActiveState} (${service.SubState}): see journalctl -u ${UNIT}` };
  const running = `running since ${new Date(started * 1000).toLocaleString("sv")}`;
  return service.UnitFileState === "enabled"
    ? { name, ok: true, detail: `${running}, starts at boot` }
    : { name, ok: false, detail: `${running}, but it doesn't start at boot: sudo systemctl enable ${UNIT}` };
}

function checkDeployed({ app }: ServiceConfig, changedSinceStart: (time: Date) => boolean): Check {
  const name = "Deployed";
  const [current, previous] = [release(app, "current"), release(app, "previous")];
  if (!current) return { name, ok: false, detail: "nothing" };
  const describe = ({ ref, commit }: { ref: string; commit: string }) => `${ref} (${commit.slice(0, 12)})`;
  const deployed = `${describe(current)}${previous ? `, previous copy ${describe(previous)}` : ""}`;
  return changedSinceStart(current.since)
    ? { name, ok: false, detail: `${deployed}, but the service started before that: sudo systemctl restart ${UNIT}` }
    : { name, ok: true, detail: deployed };
}

function checkUnit(
  config: ServiceConfig,
  service: Record<"DropInPaths" | "NeedDaemonReload", string>,
  changedSinceStart: (time: Date) => boolean,
): Check {
  const name = "Unit";
  const installed = installedUnit();
  if (installed === null) return { name, ok: false, detail: "not installed: coach unit says how" };
  if (installed !== renderUnit(config)) {
    return { name, ok: false, detail: "not what the configuration and the deployed copy give: coach unit says how to install that" };
  }
  if (service.DropInPaths) return { name, ok: false, detail: `changed by ${service.DropInPaths}` };
  if (service.NeedDaemonReload === "yes") return { name, ok: false, detail: "installed but not loaded: sudo systemctl daemon-reload, then restart" };
  if (changedSinceStart(statSync(config.file).mtime)) {
    return { name, ok: false, detail: `the configuration changed since the service started: sudo systemctl restart ${UNIT}` };
  }
  return { name, ok: true, detail: "as the configuration gives it" };
}

/** Asks the server itself, because only it can say whether the stores are in reach from inside the fence. */
async function checkStores(config: ServiceConfig, pid: string, started: number | null): Promise<Check[]> {
  const ask = () =>
    withServer(config, async (server) => ({
      database: await server.problemWith("query", { sql: "SELECT 1" }),
      documents: await server.problemWith("list_documents", {}),
    }));
  const answers = await onceItAnswers(started, ask).catch((error: unknown) => {
    if (!(error instanceof Problem)) throw error;
    return { database: error.message, documents: error.message };
  });
  return [
    answers.database === null ? checkDatabase(config) : { name: "Database", ok: false, detail: answers.database },
    answers.documents === null ? checkDocuments(config, pid) : { name: "Documents", ok: false, detail: answers.documents },
  ];
}

/** What `ask` gives. A service that has only just started is asked again until it answers: it counts as started before it listens. */
async function onceItAnswers<T>(started: number | null, ask: () => Promise<T>): Promise<T> {
  const starting = () => started !== null && Date.now() < started * 1000 + STARTING_MILLISECONDS;
  for (;;) {
    try {
      return await ask();
    } catch (error) {
      if (!(error instanceof Problem) || !starting()) throw error;
      await wait(250);
    }
  }
}

function checkDatabase({ database, databaseFolder }: ServiceConfig): Check {
  const name = "Database";
  const mode = statSync(database, { throwIfNoEntry: false })?.mode;
  if (mode === undefined) return { name, ok: false, detail: `answers, but there's no file at ${database}` };
  if ((mode & 0o077) !== 0) {
    return { name, ok: false, detail: `answers, but others on this machine may be able to open it: chmod 0700 '${databaseFolder}' && chmod 0600 '${database}'` };
  }
  return { name, ok: true, detail: "answers, private to its user" };
}

/**
 * The service gets the documents folder when it starts. If the folder is then
 * deleted and made again, or renamed, the service still has the old one until
 * it's restarted. So this compares the one it has with the one that's there.
 */
function checkDocuments({ documents }: ServiceConfig, pid: string): Check {
  const name = "Documents";
  const there = statSync(documents, { throwIfNoEntry: false });
  if (!there) return { name, ok: false, detail: `answer, but there's no folder at ${documents} any more` };
  let its;
  try {
    its = statSync(`/proc/${pid}/root${documents}`);
  } catch (error) {
    return { name, ok: true, detail: `answer (couldn't check that it's still the same folder: ${(error as Error).message})` };
  }
  return its.dev === there.dev && its.ino === there.ino
    ? { name, ok: true, detail: "answer" }
    : { name, ok: false, detail: `answer from a folder that was replaced since the service started: sudo systemctl restart ${UNIT}` };
}

function checkSync({ syncService }: ServiceConfig): Check {
  const name = "Vault sync";
  if (!syncService) return { name, ok: null, detail: "not checked: COACH_SYNC_SERVICE isn't set" };
  const { ActiveState } = unitState(syncService, "ActiveState");
  return { name, ok: ActiveState === "active", detail: ActiveState || "unknown" };
}
