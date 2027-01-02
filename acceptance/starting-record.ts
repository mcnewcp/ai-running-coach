import type { LocalDay } from "../src/core/calendar";
import { failingBackup } from "./backup";
import type { Scenario, StartingPoint } from "./scenario";
import { startThrowaway, type ThrowawayOptions, type ThrowawayServer, type Tools } from "./throwaway";
import type { ToolCall } from "./tool-call";

/** Starts a server where it's the scenario's moment, and the nightly backup is as the scenario says. */
export function startFor({ moment, lastGoodBackup }: Scenario, where: Pick<ThrowawayOptions, "temporary" | "configured">): Promise<ThrowawayServer> {
  const now = moment.instant;
  const backup = lastGoodBackup === null ? null : failingBackup(lastGoodBackup, now);
  return startThrowaway({ clock: () => now, backup, ...where });
}

/**
 * Builds the Athlete Record a scenario starts from, through the tools: the
 * starting point, then what the scenario adds. Fails if a call does, or if
 * the record then has the runner in another timezone than the scenario says,
 * or in one at all if the scenario says that there's none.
 */
export async function buildStartingRecord({ startingPoint, added, moment, hasHomeTimezone }: Scenario, tools: Tools): Promise<void> {
  await buildStartingPoint(startingPoint, tools);
  await build("Added to the record", added, tools);

  const { failed, output } = await tools.call({ tool: "today", args: {} });
  if (!hasHomeTimezone) {
    if (failed) return;
    throw new Error(`The scenario says that the Athlete Record has no Home Timezone, but by the Athlete Record it's ${inWords(output as LocalDay)}.`);
  }
  if (failed) throw new Error(`The starting Athlete Record doesn't say what day it is: ${output}`);
  const today = output as LocalDay;
  if (today.date !== moment.date || today.timezone !== moment.timezone) {
    throw new Error(`The scenario is on ${inWords(moment)}, but by the Athlete Record it's ${inWords(today)}.`);
  }
}

/** Builds only the starting point's Athlete Record. Fails if a call does. */
export const buildStartingPoint = ({ id, record }: StartingPoint, tools: Tools): Promise<void> => build(`Starting point ${id}`, record, tools);

async function build(from: string, calls: ToolCall[], tools: Tools): Promise<void> {
  for (const [index, call] of calls.entries()) {
    const { failed, output } = await tools.call(call);
    // A document that couldn't be written isn't an error to the tools.
    const conflict = (output as { status?: unknown }).status === "conflict";
    if (failed || conflict) {
      const why = conflict ? (output as { message: string }).message : output;
      throw new Error(`The starting Athlete Record couldn't be built. ${from}, call ${index + 1} (${call.tool}): ${why}`);
    }
  }
}

const inWords = ({ weekday, date, timezone }: LocalDay) => `${weekday} ${date} in ${timezone}`;
