// Plays the coach with Claude Code, as it is in its VM but fenced in harder:
// one message from the runner on stdin, and the coach's turn on stdout (README,
// "The coach and the runner are programs").
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { putProject } from "../../service/coach-project.ts";
import { claude, Stopped } from "./claude.ts";
import { CHECKOUT, flags, settingsFor, unfit } from "./fence.ts";

const { ACCEPTANCE_SERVER: server, ACCEPTANCE_SESSION: session, ACCEPTANCE_MODEL: model, ACCEPTANCE_TURNS_LEFT: turns, ACCEPTANCE_DOLLARS_LEFT: dollars } = process.env;
if (!server || !session) throw new Error("ACCEPTANCE_SERVER and ACCEPTANCE_SESSION say which server the coach uses, and which session this is.");

const folder = process.cwd();
const project = join(folder, ".mcp.json");
const begun = existsSync(project);
/** Reading is the only thing of Claude Code's own the coach is allowed in its VM. It finds the server's tools with ToolSearch. */
const has = { tools: ["Read", "ToolSearch"], server: true };

try {
  const why = unfit(folder);
  if (why) throw new Stopped(`${why}. Set TMPDIR to another folder`);
  if (!begun) putProject(CHECKOUT, folder, server);
  process.exitCode =
    (await claude(
      {
        args: [
          ...flags(has, settingsFor(folder, server)),
          // The project's CLAUDE.md, and nothing of the developer's.
          "--setting-sources", "project",
          "--mcp-config", project,
          ...(begun ? ["--resume", session] : ["--session-id", session]),
          // The VM names no model, so neither does this unless it's told to.
          ...(model ? ["--model", model] : []),
          ...(turns ? ["--max-turns", turns] : []),
          ...(dollars ? ["--max-budget-usd", dollars] : []),
        ],
        folder,
        input: readFileSync(0, "utf8"),
        has,
      },
      (line) => console.log(line),
    )) ?? 1;
} catch (error) {
  if (!(error instanceof Stopped)) throw error;
  console.log(JSON.stringify({ type: "result", subtype: "stopped", is_error: true, result: error.message }));
  process.exitCode = 1;
}
