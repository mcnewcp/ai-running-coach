import { ianaTimezone, type LocalDay, localDay, parseDate, TIMEZONE_HINT } from "../src/core/calendar";

/** When a scenario happens, for a runner who is at home. */
export type Moment = LocalDay & {
  /** HH:MM, local to the Home Timezone. */
  time: string;
  /** The same moment for the server's clock. */
  instant: Date;
};

/**
 * Reads a day like `Wednesday 2028-01-12` and a time like `18:30` in the Home
 * Timezone. The weekday is there for whoever reads the scenario, so it has to
 * be the right one.
 */
export function readMoment(day: string, time: string, timezone: string): Moment {
  const [, weekday, date] = /^([A-Z][a-z]+) (\S+)$/.exec(day) ?? [];
  if (!weekday || !date) throw new Error(`day: write the weekday and the date, like Wednesday 2028-01-12, not "${day}"`);
  parseDate(date, "day:");
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error(`time: write HH:MM, like 07:30, not "${time}"`);
  if (ianaTimezone(timezone) !== timezone) throw new Error(`home timezone: "${timezone}" isn't an IANA timezone. Use ${TIMEZONE_HINT}`);

  const instant = instantOf(date, time, timezone);
  const local = localDay(instant, timezone, "home");
  if (local.weekday !== weekday) throw new Error(`day: ${date} is a ${local.weekday}, not a ${weekday}`);
  return { ...local, time, instant };
}

/** The instant at which clocks in `timezone` show `date` and `time`: the first, if they show it twice. */
function instantOf(date: string, time: string, timezone: string): Date {
  const shown = Date.parse(`${date}T${time}:00Z`);
  // A timezone's offset around that day is one of these two, which differ if the clocks change.
  const day = 24 * 60 * 60 * 1000;
  const offsets = [shown - day, shown + day].map((around) => wallClock(around, timezone) - around);
  const instant = offsets.map((offset) => shown - offset).sort((a, b) => a - b).find((candidate) => wallClock(candidate, timezone) === shown);
  if (instant === undefined) throw new Error(`time: the clocks skip ${time} on ${date} in ${timezone}`);
  return new Date(instant);
}

/** What clocks in `timezone` show at `instant`, to the minute, as if it were UTC. */
function wallClock(instant: number, timezone: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === type)?.value;
  return Date.parse(`${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}:00Z`);
}
