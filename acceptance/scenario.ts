// Acceptance Scenarios and the starting points they build on: YAML files
// that a product owner can read (README, "Acceptance Runs").
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { z } from "zod";
import { lastGoodBackupSchema } from "./backup";
import { type Expectation, expectationSchema } from "./expectations";
import { type Moment, readMoment } from "./moment";
import { type Edit, editSchema } from "./obsidian";
import { type ToolCall, toolCallSchema } from "./tool-call";

/** Who the simulated runner is and what they're after. It's all they're given to go by. */
export type Brief = {
  is: string;
  wants: string;
  /** What they know, and say when it fits. */
  knows: string[];
  /** What they know, but don't offer. */
  saysOnlyWhenAsked: string[];
  isDoneWhen: string;
};

export type StartingPoint = { id: string; about: string; record: ToolCall[] };

export type Scenario = {
  /** The file's name without its extension, which is what the scenario is run by. */
  id: string;
  name: string;
  /** Where the runner stands, in words. */
  standing: string;
  moment: Moment;
  /** Whether the starting Athlete Record has a Home Timezone, as it has to unless the scenario says that there's none. */
  hasHomeTimezone: boolean;
  startingPoint: StartingPoint;
  /** What the scenario adds to the starting point's Athlete Record. */
  added: ToolCall[];
  /** How many days ago the last good nightly backup was, if it has failed since. Null if nothing is said about the backup. */
  lastGoodBackup: number | null;
  /** What the runner edits in Obsidian while the session is on. */
  edits: Edit[];
  brief: Brief;
  expectations: Expectation[];
};

const text = z.string().trim().min(1);

const scenarioSchema = z.strictObject({
  name: text,
  "where the runner stands": text,
  day: text,
  time: text,
  "home timezone": text,
  "home timezone in the record": z.literal("none").optional(),
  "starting point": text,
  "added to the record": z.array(toolCallSchema).default([]),
  "last good backup": lastGoodBackupSchema.nullable().default(null),
  "edits in Obsidian": z.array(editSchema).default([]),
  "the runner": z.strictObject({
    is: text,
    wants: text,
    knows: z.array(text).default([]),
    "says only when asked": z.array(text).default([]),
    "is done when": text,
  }),
  expectations: z.array(expectationSchema).min(1),
});

const startingPointSchema = z.strictObject({ about: text, record: z.array(toolCallSchema) });

/** What scenarios' and starting points' files end in. No other file is read. */
export const EXTENSION = ".yaml";

/** Where scenarios and starting points live. */
const FOLDER = import.meta.dirname;

/** The scenarios called `ids`, or every one if there are none. `folder` holds `scenarios/` and `starting-points/`. */
export function readScenarios(ids: string[] = [], folder = FOLDER): Scenario[] {
  const there = idsIn(join(folder, "scenarios"));
  const unknown = ids.filter((id) => !there.includes(id));
  if (unknown.length > 0) {
    throw new Error(`There's no scenario called ${unknown.join(" or ")}. There ${there.length === 1 ? "is" : "are"}: ${there.join(", ")}.`);
  }
  return (ids.length > 0 ? ids : there).map((id) => readScenario(id, folder));
}

function readScenario(id: string, folder: string): Scenario {
  return readFile(folder, `scenarios/${id}.yaml`, scenarioSchema, (file) => {
    const runner = file["the runner"];
    return {
      id,
      name: file.name,
      standing: file["where the runner stands"],
      moment: readMoment(file.day, file.time, file["home timezone"]),
      hasHomeTimezone: file["home timezone in the record"] !== "none",
      startingPoint: readStartingPoint(file["starting point"], folder),
      added: file["added to the record"],
      lastGoodBackup: file["last good backup"],
      edits: file["edits in Obsidian"],
      brief: {
        is: runner.is,
        wants: runner.wants,
        knows: runner.knows,
        saysOnlyWhenAsked: runner["says only when asked"],
        isDoneWhen: runner["is done when"],
      },
      expectations: file.expectations,
    };
  });
}

/** The starting point called `id`. `folder` holds `starting-points/`. */
export function readStartingPoint(id: string, folder: string): StartingPoint {
  const there = idsIn(join(folder, "starting-points"));
  if (!there.includes(id)) throw new Error(`there's no starting point called "${id}". There are: ${there.join(", ")}`);
  return readFile(folder, `starting-points/${id}.yaml`, startingPointSchema, (file) => ({ id, ...file }));
}

/** Reads a file and makes something of it, or fails naming the file and all that's wrong with it. */
function readFile<T, R>(folder: string, path: string, schema: z.ZodType<T>, make: (file: T) => R): R {
  try {
    const parsed = schema.safeParse(parse(readFileSync(join(folder, path), "utf8")));
    if (!parsed.success) {
      throw new Error(parsed.error.issues.map((issue) => `${issue.path.join(" > ") || "the file"}: ${issue.message}`).join("; "));
    }
    return make(parsed.data);
  } catch (error) {
    throw new Error(`${path}: ${(error as Error).message}`, { cause: error });
  }
}

/** The ids of the scenarios or starting points in `folder`. */
export function idsIn(folder: string): string[] {
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((name) => name.endsWith(EXTENSION))
    .map((name) => name.slice(0, -EXTENSION.length))
    .sort();
}
