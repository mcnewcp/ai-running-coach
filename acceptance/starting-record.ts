import type { LocalDay } from "../src/core/calendar";
import type { Scenario } from "./scenario";
import type { Tools } from "./throwaway";
import type { ToolCall } from "./tool-call";

/**
 * Builds the Athlete Record a scenario starts from, through the tools: the
 * starting point, then what the scenario adds. Fails if a call does, or if
 * the record then has the runner in another timezone than the scenario says.
 */
export async function buildStartingRecord({ startingPoint, added, moment }: Scenario, tools: Tools): Promise<void> {
  const build = async (from: string, calls: ToolCall[]) => {
    for (const [index, call] of calls.entries()) {
      const { failed, output } = await tools.call(call);
      // A document that couldn't be written isn't an error to the tools.
      const conflict = (output as { status?: unknown }).status === "conflict";
      if (failed || conflict) {
        const why = conflict ? (output as { message: string }).message : output;
        throw new Error(`The starting Athlete Record couldn't be built. ${from}, call ${index + 1} (${call.tool}): ${why}`);
      }
    }
  };
  await build(`Starting point ${startingPoint.id}`, startingPoint.record);
  await build("Added to the record", added);

  const { failed, output } = await tools.call({ tool: "today", args: {} });
  if (failed) throw new Error(`The starting Athlete Record doesn't say what day it is: ${output}`);
  const today = output as LocalDay;
  if (today.date !== moment.date || today.timezone !== moment.timezone) {
    throw new Error(`The scenario is on ${inWords(moment)}, but by the Athlete Record it's ${inWords(today)}.`);
  }
}

const inWords = ({ weekday, date, timezone }: LocalDay) => `${weekday} ${date} in ${timezone}`;
