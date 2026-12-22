// The `npm run import` command, run as a process of its own over the
// synthetic archive, into this file's stores.
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { FIXTURE_FOLDER } from "./archive-fixture";
import { callTool, connect, storage } from "./mcp";

function runImport(...args: string[]): { code: number | null; output: string; error: string } {
  const { status, stdout, stderr } = spawnSync(process.execPath, ["--import", "tsx", "scripts/import.ts", ...args], {
    cwd: join(import.meta.dirname, ".."),
    encoding: "utf8",
  });
  return { code: status, output: stdout, error: stderr };
}

/** A temporary folder that goes when the test finishes. */
function temporaryFolder(): string {
  const folder = mkdtempSync(join(tmpdir(), "ai-running-coach-import-"));
  onTestFinished(() => rmSync(folder, { recursive: true }));
  return folder;
}

describe("the import command", () => {
  it("rebuilds the stores named on the command line, prints both reports, and fails if anything didn't match", async () => {
    const { code, output } = runImport(FIXTURE_FOLDER, "--database", storage.database, "--documents", storage.documents);
    expect(output).toMatch(/DIFF +Runs +13 +12/);
    expect(output).toMatch(/Unresolved records \(not imported\): 1/);
    expect(output).toMatch(/Documents written to the vault: 10/);
    expect(output).toMatch(/Links that couldn't be rewritten \(left as they were\): 1/);
    expect(code).toBe(1);

    const client = await connect();
    expect(await callTool(client, "query", { sql: "SELECT COUNT(*) FROM runs" })).toMatchObject({ rows: [[12]] });
    const { documents } = (await callTool(client, "list_documents")) as { documents: unknown[] };
    expect(documents).toHaveLength(10);
  });

  it("creates stores that aren't there, takes the extraction from its own folder, and succeeds if everything matched", async () => {
    const folder = temporaryFolder();
    const [archive, extraction] = [join(folder, "archive"), join(folder, "reviewed")];
    cpSync(FIXTURE_FOLDER, archive, { recursive: true });
    cpSync(join(archive, "extraction"), extraction, { recursive: true });
    rmSync(join(archive, "extraction"), { recursive: true });
    // Take out the fixture's two deliberate problems.
    const edit = (path: string, from: string | RegExp) => {
      const text = readFileSync(join(archive, path), "utf8");
      expect(text).toMatch(from);
      writeFileSync(join(archive, path), text.replace(from, ""));
    };
    edit("data/runs.csv", /^2030-12-30.*\n/m);
    edit("programs/2031-01-synthetic-spring-half/logs/week-01.md", "(../../../notes/gone.md)");

    const [database, documents] = [join(folder, "stores/record.sqlite"), join(folder, "stores/vault")];
    const { code, output } = runImport(archive, "--extraction", extraction, "--database", database, "--documents", documents);
    expect(output).not.toMatch(/DIFF/);
    expect(code).toBe(0);
    // Private to the user who ran it: the stores hold the whole Athlete Record.
    const created = readdirSync(join(folder, "stores"), { recursive: true, encoding: "utf8" });
    for (const name of created) expect([name, statSync(join(folder, "stores", name)).mode & 0o077]).toEqual([name, 0]);
    expect(readFileSync(join(documents, "Runner Profile.md"), "utf8")).toMatch(/^---\ntimezone: Europe\/London\n---\n/);
  });

  it.each([
    ["no stores", [FIXTURE_FOLDER]],
    ["no documents folder", [FIXTURE_FOLDER, "--database", "unused.sqlite"]],
    ["no archive", ["--database", "unused.sqlite", "--documents", "unused"]],
    ["an option it doesn't have", [FIXTURE_FOLDER, "--remote"]],
  ])("says how to use it, and imports nothing, when given %s", (_, args) => {
    const { code, error } = runImport(...args);
    expect(code).toBe(2);
    expect(error).toMatch(/Usage: npm run import/);
  });
});
