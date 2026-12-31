// The server takes its clock when it's put together, so a session can happen
// on a chosen day. The day here is long gone by the machine's own clock, so a
// tool that reads that one instead gives another answer.
import { beforeEach, describe, expect, it } from "vitest";
import { writeBackupReport } from "../src/backup-state";
import { runnerProfile } from "./fixtures";
import { callTool, connect, resetDatabase, resetDocuments, serveAt, writeRunnerProfile } from "./mcp";
import { temporaryFolder } from "./temporary-folder";

/** Sunday 2026-03-01, 21:00 in the Home Timezone (America/Chicago); already Monday in UTC. */
const sundayEvening = new Date("2026-03-02T03:00:00Z");

beforeEach(async () => {
  await resetDatabase();
  resetDocuments();
  await writeRunnerProfile(await connect(), runnerProfile("timezone: America/Chicago"));
});

describe("a server with a fixed clock", () => {
  it("reports that day from today", async () => {
    const client = await connect(await serveAt(sundayEvening));
    expect(await callTool(client, "today")).toMatchObject({ date: "2026-03-01", weekday: "Sunday" });
  });

  it("starts a coaching session on that day", async () => {
    const client = await connect(await serveAt(sundayEvening));
    expect(await callTool(client, "get_coaching_context")).toMatchObject({
      today: { date: "2026-03-01", weekday: "Sunday" },
      week: { start: "2026-02-23", end: "2026-03-01" },
    });
  });

  it("checks the Mileage Cap of that day's week when it isn't given one", async () => {
    const client = await connect(await serveAt(sundayEvening));
    expect(await callTool(client, "check_mileage_cap", { proposed_week_miles: 10 })).toMatchObject({
      week: { start: "2026-02-23", end: "2026-03-01" },
    });
  });

  it.each([
    ["says nothing about a backup from the night before", "2026-03-01T09:00:00Z", /^null$/],
    ["says how long before that day the last good backup was", "2026-02-27T03:00:00Z", /hasn't run.*3 days ago/],
  ])("%s", async (_, lastSuccess, expected) => {
    const backupState = temporaryFolder("backup-state");
    writeBackupReport(backupState, { started: lastSuccess, finished: lastSuccess, problem: null, lastSuccess });
    const client = await connect(await serveAt(sundayEvening, backupState));
    expect(String((await callTool(client, "get_coaching_context")).backupWarning)).toMatch(expected);
  });
});
