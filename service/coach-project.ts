// What the coach works from: the project it's started in, and its settings.
// The coach's VM (vm-update.ts) and the coach of an Acceptance Run
// (acceptance/claude/) are both filled from here, so they can't drift apart.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fillIn } from "./unit.ts";

/** The Coaching Framework: what the coach reads of a copy of the repo. Not the code, or the skills for working on it. */
const FRAMEWORK = ["CLAUDE.md", "GLOSSARY.md", "resources"];

/** Makes the coach's project in `folder` from a copy of the repo, with the MCP server at `url`. */
export function putProject(copy: string, folder: string, url: string): void {
  mkdirSync(folder, { recursive: true });
  for (const name of FRAMEWORK) cpSync(join(copy, name), join(folder, name), { recursive: true });
  writeFileSync(join(folder, ".mcp.json"), filled(copy, "mcp.json", { URL: url }));
}

/** A file of the copy's service/vm/, with `values` filled in. */
export const filled = (copy: string, template: string, values: Record<string, string>): string =>
  fillIn(readFileSync(join(copy, "service/vm", template), "utf8"), values);
