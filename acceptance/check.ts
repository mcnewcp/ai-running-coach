// Checks the scenario files without playing the coach: whatever can be known
// to be wrong with one before a session is held, and paid for.
import type { Tool } from "@modelcontextprotocol/client";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { callProblems } from "./call-problems";
import type { NamedCall } from "./expectations";
import { isLike, isPattern } from "./expectations/path-pattern";
import { EXTENSION, idsIn, readScenarios, readStartingPoint, type Scenario, type StartingPoint } from "./scenario";
import { takeSnapshot } from "./snapshot";
import { buildStartingPoint, buildStartingRecord, startFor } from "./starting-record";
import { connectTo, startThrowaway, type ThrowawayOptions, type ThrowawayServer, type Tools } from "./throwaway";
import type { ToolCall } from "./tool-call";

type Where = Pick<ThrowawayOptions, "temporary" | "configured">;

/**
 * Everything that's wrong with the scenarios and starting points in `folder`,
 * a line each that starts with the file's path. It goes by what's in the
 * folder, so a new file is checked without being listed anywhere.
 */
export async function problemsIn(folder: string, where: Where): Promise<string[]> {
  const scenarios = idsIn(join(folder, "scenarios"));
  const problems = scenarios.length === 0 ? ["scenarios: there are no scenarios here"] : [];
  for (const id of scenarios) {
    problems.push(...(await problemsOf(`scenarios/${id}${EXTENSION}`, () => readScenarios([id], folder)[0]!, (scenario) => scenarioProblems(scenario, where))));
  }
  problems.push(...neverRead(folder, "scenarios"));
  for (const id of idsIn(join(folder, "starting-points"))) {
    problems.push(
      ...(await problemsOf(`starting-points/${id}${EXTENSION}`, () => readStartingPoint(id, folder), (point) => startingPointProblems(point, where))),
    );
  }
  problems.push(...neverRead(folder, "starting-points"));
  return problems;
}

/** What's wrong with the file at `path`: why it can't be read, or else what `check` finds or fails with. */
async function problemsOf<T>(path: string, read: () => T, check: (file: T) => Promise<string[]>): Promise<string[]> {
  let file: T;
  try {
    file = read();
  } catch (error) {
    // It names the file itself.
    return [(error as Error).message];
  }
  const problems = await check(file).catch((error: Error) => [error.message]);
  return problems.map((problem) => `${path}: ${problem}`);
}

/** The files in a folder that aren't taken for a scenario or a starting point. */
function neverRead(folder: string, name: string): string[] {
  if (!existsSync(join(folder, name))) return [];
  return readdirSync(join(folder, name))
    .filter((file) => !file.endsWith(EXTENSION) && !file.startsWith("."))
    .map((file) => `${name}/${file}: this file is never read: its name has to end in ${EXTENSION}`);
}

async function startingPointProblems(point: StartingPoint, where: Where): Promise<string[]> {
  // What day it is comes with a scenario. Until then any will do.
  return using(await startThrowaway({ clock: () => new Date(0), ...where }), async (tools) => {
    await buildStartingPoint(point, tools);
    return madeProblems("record", point.record, await tools.list());
  });
}

async function scenarioProblems(scenario: Scenario, where: Where): Promise<string[]> {
  return using(await startFor(scenario, where), async (tools) => {
    await buildStartingRecord(scenario, tools);
    const registered = await tools.list();
    const problems = madeProblems("added to the record", scenario.added, registered);
    // As the run reads it before the session.
    const { documents } = await takeSnapshot(tools);
    for (const [index, { document }] of scenario.edits.entries()) {
      problems.push(...at("edits in Obsidian", index, await documentProblems(document, documents, tools)));
    }
    // With those that the edits make. What's tried out below isn't there.
    const there = [...documents.keys()];
    for (const [index, { names }] of scenario.expectations.entries()) {
      for (const named of names.calls) {
        const wrong = [...callProblems(named, registered), ...patternProblems(named, there, registered)];
        problems.push(...at("expectations", index, wrong.length > 0 ? wrong : await queryProblems(named, tools)));
      }
      for (const path of names.documents) problems.push(...at("expectations", index, await documentProblems(path, documents, tools)));
    }
    return problems;
  });
}

/** What's wrong with calls that were made and worked: the server ignores an argument it doesn't know. */
const madeProblems = (list: string, calls: ToolCall[], registered: Tool[]): string[] =>
  calls.flatMap((call, index) => at(list, index, callProblems({ call, made: true }, registered)));

/** Says of each problem which entry of which list it's with, as the reading of a file does. */
const at = (list: string, index: number, problems: string[]): string[] => problems.map((problem) => `${list} > ${index}: ${problem}`);

/** Why a query that an expectation makes doesn't run. Its SQL is as wrong before the session as after it, whatever the coach does. */
async function queryProblems({ call, made }: NamedCall, tools: Tools): Promise<string[]> {
  if (!made || call.tool !== "query") return [];
  const { failed, output } = await tools.call(call);
  return failed ? [`query: ${output}`] : [];
}

/**
 * Why a pattern for a document's path may never match, if the expectation
 * needs it to be like one that's `there`: to be read, or, if the call mustn't
 * be made, to show that it isn't misspelt. One that's to be written may be new,
 * and the scenario fails if it never is.
 */
function patternProblems({ call: { tool, args }, unwanted }: NamedCall, there: string[], registered: Tool[]): string[] {
  const { path } = args;
  const reads = registered.find(({ name }) => name === tool)?.annotations?.readOnlyHint === true;
  if (!isPattern(path) || !(unwanted || reads) || there.some((document) => isLike(document, path))) return [];
  return [`no document of the starting Athlete Record is like "${path}", so it may be misspelt and never match. Add such a document to the record, or name the path`];
}

/** Why no document can ever be at `path`. If there's none in `documents`, it tries to write one. */
async function documentProblems(path: string, documents: Map<string, string>, tools: Tools): Promise<string[]> {
  if (documents.has(path)) return [];
  const { failed, output } = await tools.call({ tool: "write_document", args: { path, content: "Can it be here?", create_only: true } });
  if (failed) return [String(output)];
  documents.set(path, "");
  return [];
}

/** Has `use` call the server's tools, and closes the server. */
async function using<T>(server: ThrowawayServer, use: (tools: Tools) => Promise<T>): Promise<T> {
  try {
    const tools = await connectTo(server);
    try {
      return await use(tools);
    } finally {
      await tools.close();
    }
  } finally {
    await server.close();
  }
}
