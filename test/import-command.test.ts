// The `npm run import` command, run as a process of its own over the
// synthetic archive, into this file's stores or a test's own. What's in them is
// checked through the tools, on a server started over them. What isn't, because
// no tool shows it, is a named exception to the one seam (README, Testing):
// whether anything on disk changed, and a trigger that makes the database fail.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it, onTestFinished } from "vitest";
import { FIXTURE_FOLDER } from "./archive-fixture";
import { callTool, connect, storage, withServerOn } from "./mcp";
import { temporaryFolder } from "./temporary-folder";

type Outcome = { code: number | null; output: string; error: string };

function runImport(...args: string[]): Outcome {
  return answering("", ...args);
}

/** Runs the import with `answer` typed into it, and nothing more to come. */
function answering(answer: string, ...args: string[]): Outcome {
  const { status, stdout, stderr } = spawnSync(process.execPath, ["--import", "tsx", "scripts/import.ts", ...args], {
    cwd: join(import.meta.dirname, ".."),
    encoding: "utf8",
    input: answer,
  });
  return { code: status, output: stdout, error: stderr };
}

/** Runs the import, and `meanwhile` once it asks whether to go ahead. Then says yes. */
async function whileItAsks(meanwhile: () => unknown, ...args: string[]): Promise<Outcome> {
  const child = spawn(process.execPath, ["--import", "tsx", "scripts/import.ts", ...args], { cwd: join(import.meta.dirname, "..") });
  const said = { output: "", error: "" };
  child.stderr.on("data", (chunk) => (said.error += String(chunk)));
  const asked = new Promise<void>((resolve) => {
    child.stdout.on("data", (chunk) => {
      said.output += String(chunk);
      if (said.output.includes("Go ahead?")) resolve();
    });
  });
  const closed = once(child, "close") as Promise<[number | null]>;
  await Promise.race([asked, closed]);
  await meanwhile();
  child.stdin.end("y\n");
  const [code] = await closed;
  return { code, ...said };
}

/** Stores of the test's own, and an archive it can change. */
function scratch() {
  const folder = temporaryFolder("import");
  const archive = join(folder, "archive");
  const [database, documents] = [join(folder, "stores/record.sqlite"), join(folder, "stores/vault")];
  cpSync(FIXTURE_FOLDER, archive, { recursive: true });
  return {
    archive,
    stores: join(folder, "stores"),
    database,
    documents,
    run: (...args: string[]) => runImport(archive, "--database", database, "--documents", documents, ...args),
    answer: (answer: string) => answering(answer, archive, "--database", database, "--documents", documents),
    whileItAsks: (meanwhile: () => unknown) => whileItAsks(meanwhile, archive, "--database", database, "--documents", documents),
  };
}

const WEEK_1 = "programs/2031-01-synthetic-spring-half/logs/week-01.md";
const WEEK_2 = "programs/2031-01-synthetic-spring-half/logs/week-02.md";
const VAULT_WEEK_1 = "Programs/2031-01-synthetic-spring-half/Logs/week-01.md";
const VAULT_WEEK_2 = "Programs/2031-01-synthetic-spring-half/Logs/week-02.md";

/** Everything on disk under `folder`, hidden files included: what each is, holds, and when it last changed at all. */
function onDisk(folder: string): Record<string, unknown> {
  const names = readdirSync(folder, { recursive: true, encoding: "utf8" }).sort();
  return Object.fromEntries(
    ["", ...names].map((name) => {
      const file = join(folder, name);
      const { ino, mode, mtimeNs, ctimeNs } = lstatSync(file, { bigint: true });
      return [name, { ino, mode, mtimeNs, ctimeNs, content: lstatSync(file).isFile() ? readFileSync(file, "hex") : null }];
    }),
  );
}

describe("the import command", () => {
  it("rebuilds the stores named on the command line, prints both reports, and fails if anything didn't match", async () => {
    const { code, output } = runImport(FIXTURE_FOLDER, "--database", storage.database, "--documents", storage.documents, "--yes");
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
    const folder = temporaryFolder("import");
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
    const { code, output } = runImport(archive, "--extraction", extraction, "--database", database, "--documents", documents, "--yes");
    expect(output).not.toMatch(/DIFF/);
    expect(code).toBe(0);
    // Private to the user who ran it: the stores hold the whole Athlete Record.
    const created = readdirSync(join(folder, "stores"), { recursive: true, encoding: "utf8" });
    for (const name of created) expect([name, statSync(join(folder, "stores", name)).mode & 0o077]).toEqual([name, 0]);
    expect(readFileSync(join(documents, "Runner Profile.md"), "utf8")).toMatch(/^---\ntimezone: Europe\/London\n---\n/);
  });

  it("changes nothing on disk when it's run again straight after", () => {
    const { run, stores } = scratch();
    run("--yes");
    const before = onDisk(stores);
    const { output } = run("--yes");
    expect(onDisk(stores)).toEqual(before);
    expect(output).toMatch(/Documents left as they are: 10/);
  });

  it("leaves a document alone that differs only by the byte order mark an editor put there", () => {
    const { run, archive, documents, stores } = scratch();
    run("--yes");
    const file = join(documents, VAULT_WEEK_1);
    writeFileSync(file, `\uFEFF${readFileSync(file, "utf8")}`);
    const before = onDisk(stores);
    expect(run("--yes").output).toMatch(/Nothing to change/);
    expect(onDisk(stores)).toEqual(before);

    // Or the archive's own copy has one.
    writeFileSync(join(archive, WEEK_2), `\uFEFF${readFileSync(join(archive, WEEK_2), "utf8")}`);
    run("--yes");
    expect(run("--yes").output).toMatch(/Nothing to change/);
  });

  it("replaces a changed document, writes a new one, removes one the archive dropped, and touches nothing else", () => {
    const { run, archive, documents } = scratch();
    run("--yes");
    mkdirSync(join(documents, ".obsidian"));
    writeFileSync(join(documents, ".obsidian/app.json"), "{}");
    writeFileSync(join(documents, "route.png"), "synthetic");
    const before = onDisk(documents);

    // The runner's edit in the vault, and three changes in the archive.
    writeFileSync(join(documents, "Runner Profile.md"), "# Edited on the phone\n");
    writeFileSync(join(archive, WEEK_1), "# Week 1, revised\n");
    rmSync(join(archive, WEEK_2));
    writeFileSync(join(archive, "programs/2031-01-synthetic-spring-half/logs/week-03.md"), "# Week 3\n");
    const { output } = run("--yes");
    expect(output).toMatch(/Documents written to the vault: 1\n/);
    expect(output).toMatch(/Documents replaced: 2\n/);
    expect(output).toMatch(/Documents removed: 1\n/);
    expect(output).toMatch(/Documents left as they are: 7\n/);

    const after = onDisk(documents);
    const files = (disk: typeof before) => Object.keys(disk).filter((path) => /\.\w+$/.test(path) && path !== ".coach-staging");
    const added = files(after).filter((path) => !(path in before));
    const touched = files(after).filter((path) => path in before && !isDeepStrictEqual(after[path], before[path]));
    expect(added).toEqual(["Programs/2031-01-synthetic-spring-half/Logs/week-03.md"]);
    expect(touched).toEqual([VAULT_WEEK_1, "Runner Profile.md"]);
    expect(files(before).filter((path) => !(path in after))).toEqual([VAULT_WEEK_2]);
    expect(readFileSync(join(documents, VAULT_WEEK_1), "utf8")).toBe("# Week 1, revised\n");
    expect(readFileSync(join(documents, "Runner Profile.md"), "utf8")).toMatch(/^---\ntimezone: /);
  });

  it("reports in a dry run what it would write, replace and remove, and changes nothing", () => {
    const { run, archive, documents, stores } = scratch();
    run("--yes");
    writeFileSync(join(archive, WEEK_1), "# Week 1, revised\n");
    rmSync(join(archive, WEEK_2));
    writeFileSync(join(archive, "programs/2031-01-synthetic-spring-half/logs/week-03.md"), "# Week 3\n");
    // Left by a crash. The server's next start clears it, and so does an import, but not a dry run.
    writeFileSync(join(documents, ".coach-staging/00000000-0000-4000-8000-000000000000.staged"), "synthetic");
    const before = onDisk(stores);
    const { output, code } = run("--dry-run");
    expect(output).toMatch(/Documents to write: 1\n +Programs\/2031-01-synthetic-spring-half\/Logs\/week-03\.md\n/);
    expect(output).toMatch(/Documents to replace: 1\n +Programs\/2031-01-synthetic-spring-half\/Logs\/week-01\.md\n/);
    expect(output).toMatch(/Documents to remove: 1\n +Programs\/2031-01-synthetic-spring-half\/Logs\/week-02\.md\n/);
    // Both reports, as when it's for real.
    expect(output).toMatch(/DIFF +Runs +13 +12/);
    expect(output).toMatch(/Links that couldn't be rewritten \(left as they were\): 0/);
    expect(output).toMatch(/Dry run: nothing was changed\./);
    expect(onDisk(stores)).toEqual(before);
    expect(code).toBe(1);
  });

  it("creates no stores in a dry run, and says they aren't there", () => {
    const { run, stores } = scratch();
    const { output } = run("--dry-run");
    expect(output).toMatch(/Documents to write: 10\n/);
    expect(output).toMatch(/record\.sqlite isn't there yet/);
    expect(output).toMatch(/vault isn't there yet/);
    expect(existsSync(stores)).toBe(false);
  });

  it("says what it will remove and asks before it changes anything", () => {
    const { run, answer, archive, documents, stores } = scratch();
    run("--yes");
    rmSync(join(archive, WEEK_2));
    writeFileSync(join(archive, "data/runs.csv"), readFileSync(join(archive, "data/runs.csv"), "utf8").replace(/^2030-12-30.*\n/m, ""));
    const before = onDisk(stores);
    for (const no of ["n\n", "\n", "maybe\n", ""]) {
      const { output, code } = answer(no);
      expect(output).toMatch(/Documents to remove: 1\n +Programs\/2031-01-synthetic-spring-half\/Logs\/week-02\.md\n[^]*Go ahead\? \[y\/N\]/);
      expect(output).toMatch(/Nothing was changed\./);
      expect(onDisk(stores)).toEqual(before);
      expect(code).toBe(1);
    }
    const { output } = answer("y\n");
    expect(output).toMatch(/Documents removed: 1\n/);
    expect(existsSync(join(documents, VAULT_WEEK_2))).toBe(false);
  });

  it.each<[string, (documents: string) => void]>([
    ["edits a document it would replace", (documents) => writeFileSync(join(documents, VAULT_WEEK_1), "# Edited since\n")],
    ["edits a document it would remove", (documents) => writeFileSync(join(documents, VAULT_WEEK_2), "# Edited since\n")],
  ])("changes neither store when the runner %s while it asks", async (_, edit) => {
    const { run, whileItAsks, archive, documents, stores } = scratch();
    run("--yes");
    writeFileSync(join(archive, WEEK_1), "# Week 1, revised\n");
    rmSync(join(archive, WEEK_2));
    writeFileSync(join(archive, "data/runs.csv"), readFileSync(join(archive, "data/runs.csv"), "utf8").replace(/^2031-01-23.*\n/m, ""));
    let before = {};
    const { code, output, error } = await whileItAsks(() => {
      edit(documents);
      before = onDisk(stores);
    });
    expect(output).toMatch(/The database .*replaced whole/);
    expect(error).toMatch(/changed while the import was running/);
    expect(error).toMatch(/hold what they held before/);
    expect(onDisk(stores)).toEqual(before);
    expect(code).toBe(1);
  });

  /** Runs the server's entry point over the stores until it stops, and returns what it says. */
  const serverOver = ({ database, documents }: { database: string; documents: string }) =>
    spawnSync(process.execPath, ["--import", "tsx", "src/main.ts"], {
      cwd: join(import.meta.dirname, ".."),
      env: { PATH: process.env.PATH, COACH_DATABASE: database, COACH_DOCUMENTS: documents, COACH_PORT: "0" },
      encoding: "utf8",
      timeout: 10_000,
    }).stderr;

  it("keeps the server from starting until it's done", async () => {
    const at = scratch();
    at.run("--yes");
    writeFileSync(join(at.archive, WEEK_1), "# Week 1, revised\n");
    let said = "";
    const { output } = await at.whileItAsks(() => (said = serverOver(at)));
    expect(said).toMatch(/didn't start.*in use/);
    expect(output).toMatch(/Documents replaced: 1\n/);
  });

  it("changes nothing while the server is running, but can still do a dry run", async () => {
    const { run, archive, database, documents, stores } = scratch();
    run("--yes");
    writeFileSync(join(archive, WEEK_1), "# Week 1, revised\n");
    const server = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
      cwd: join(import.meta.dirname, ".."),
      env: { PATH: process.env.PATH, COACH_DATABASE: database, COACH_DOCUMENTS: documents, COACH_PORT: "0" },
    });
    onTestFinished(() => void server.kill("SIGKILL"));
    await once(server.stdout, "data");
    const before = onDisk(stores);
    const { code, error } = run("--yes");
    expect(error).toMatch(/in use/);
    expect(error).toMatch(/Nothing was changed\./);
    expect(code).toBe(1);
    expect(run("--dry-run").output).toMatch(/Documents to replace: 1\n/);
    expect(onDisk(stores)).toEqual(before);
  });

  it("asks nothing when there's nothing to change", () => {
    const { run } = scratch();
    run("--yes");
    const { output } = run();
    expect(output).not.toMatch(/Go ahead/);
    expect(output).toMatch(/Nothing to change/);
  });

  it("says how many records it will replace, when the database has others than the archive", async () => {
    const { run, ...at } = scratch();
    const shoes = () =>
      withServerOn(at, async (client) => {
        const { shoes } = await callTool(client, "list_shoes", { includeRetired: true });
        return (shoes as { id: string }[]).map(({ id }) => id);
      });
    run("--yes");
    const imported = await shoes();
    await withServerOn(at, (client) => callTool(client, "add_shoe", { id: "racer-red" }));
    expect(await shoes()).toEqual([...imported, "racer-red"].sort());

    const { output } = run();
    expect(output).toMatch(new RegExp(`shoes +${imported.length + 1} -> ${imported.length}\\n`));
    run("--yes");
    expect(await shoes()).toEqual(imported);
  });

  it("leaves the whole old record, and the vault, if the database can't be rebuilt", async () => {
    const { run, archive, stores, ...at } = scratch();
    run("--yes");
    const db = new DatabaseSync(at.database);
    // Fails near the end, after most of the new record is in.
    db.exec("CREATE TRIGGER synthetic_failure BEFORE INSERT ON race_results BEGIN SELECT RAISE(ABORT, 'synthetic failure'); END");
    db.close();
    /** What the record holds, table by table, as the tools show it. */
    const record = () =>
      withServerOn(at, (client) =>
        Promise.all(["runs", "check_ins", "race_results", "programs"].map((table) => callTool(client, "query", { sql: `SELECT * FROM ${table}` }))),
      );
    // One record less than the archive has, so there's something to rebuild.
    await withServerOn(at, async (client) => {
      const { rows } = await callTool(client, "query", { sql: "SELECT MIN(date) FROM check_ins" });
      await callTool(client, "delete_check_in", { date: (rows as string[][])[0]![0] });
    });
    const before = await record();
    const vault = onDisk(join(stores, "vault"));
    writeFileSync(join(archive, WEEK_1), "# Week 1, revised\n");
    const { code, error } = run("--yes");
    expect(code).toBe(1);
    expect(error).toMatch(/synthetic failure/);
    expect(onDisk(join(stores, "vault"))).toEqual(vault);
    expect(await record()).toEqual(before);
  });

  it.each<[string, (at: { archive: string; documents: string }) => void, RegExp[]]>([
    [
      "names other devices don't accept",
      ({ archive }) => {
        writeFileSync(join(archive, "programs/2031-01-synthetic-spring-half/logs/week 1: easy.md"), "# Synthetic\n");
        writeFileSync(join(archive, "programs/2031-01-synthetic-spring-half/logs/what?.md"), "# Synthetic\n");
      },
      [/week 1: easy\.md.*can't have :/, /what\?\.md.*can't have \?/],
    ],
    [
      "two names that differ only by case",
      ({ archive }) => writeFileSync(join(archive, WEEK_1.replace("week-01", "Week-01")), "# Synthetic\n"),
      [/Week-01\.md.*week-01\.md/],
    ],
    [
      "two folders that differ only by case",
      ({ archive }) => {
        mkdirSync(join(archive, "programs/2031-01-Synthetic-spring-half/plans"), { recursive: true });
        writeFileSync(join(archive, "programs/2031-01-Synthetic-spring-half/plans/other.md"), "# Synthetic\n");
      },
      [/2031-01-Synthetic-spring-half.*2031-01-synthetic-spring-half/],
    ],
    [
      "a name that differs only by case from something in the vault",
      ({ archive, documents }) => {
        writeFileSync(join(archive, "programs/2031-01-synthetic-spring-half/logs/photo.md"), "# Synthetic\n");
        mkdirSync(join(documents, "Programs/2031-01-synthetic-spring-half/Logs/Photo.md"));
      },
      [/photo\.md.*Photo\.md/],
    ],
    [
      "a document where the vault has a folder",
      ({ archive, documents }) => {
        writeFileSync(join(archive, "programs/2031-01-synthetic-spring-half/logs/photo.md"), "# Synthetic\n");
        mkdirSync(join(documents, "Programs/2031-01-synthetic-spring-half/Logs/photo.md"));
      },
      [/photo\.md.*folder/],
    ],
    [
      "a document that's too large",
      ({ archive }) => writeFileSync(join(archive, WEEK_1), "x".repeat(1024 * 1024 + 1)),
      [/week-01\.md.*larger than 1 MiB/],
    ],
    [
      "a document where the vault has a symlink",
      ({ documents }) => {
        rmSync(join(documents, VAULT_WEEK_1));
        symlinkSync("../../../route.png", join(documents, VAULT_WEEK_1));
      },
      [/week-01\.md.*symlink/],
    ],
  ])("changes nothing, and says why, when the vault can't take %s", (_, change, reasons) => {
    const { run, archive, documents, stores } = scratch();
    run("--yes");
    change({ archive, documents });
    rmSync(join(archive, WEEK_2));
    const before = onDisk(stores);
    for (const flag of ["--dry-run", "--yes"]) {
      const { code, error } = run(flag);
      for (const reason of reasons) expect(error).toMatch(reason);
      expect(error).toMatch(/Nothing was changed\./);
      expect(onDisk(stores)).toEqual(before);
      expect(code).toBe(1);
    }
  });

  it("can rename a document by case alone, because the old one goes first", () => {
    const { run, archive, documents } = scratch();
    run("--yes");
    renameSync(join(archive, WEEK_2), join(archive, WEEK_2.replace("week-02", "Week-02")));
    const { output } = run("--yes");
    expect(output).toMatch(/Documents removed: 1\n/);
    expect(readdirSync(join(documents, "Programs/2031-01-synthetic-spring-half/Logs")).sort()).toEqual(["Week-02.md", "week-01.md"]);
  });

  it("fails if two archive files make the same document, because one of them isn't imported", () => {
    const { run, archive } = scratch();
    const config = join(archive, "extraction/vault.json");
    writeFileSync(
      config,
      readFileSync(config, "utf8").replace('"resources": [', '"resources": [{ "from": "data/shoes.md", "to": "Resources/synthetic-rehab.md" }, '),
    );
    const { output, code } = run("--yes");
    expect(output).toMatch(/Missing from the vault: 1\n.*Another document is already at Resources\/synthetic-rehab\.md/);
    expect(code).toBe(1);
  });

  it.each([
    ["no stores", [FIXTURE_FOLDER]],
    ["no documents folder", [FIXTURE_FOLDER, "--database", "unused.sqlite"]],
    ["no archive", ["--database", "unused.sqlite", "--documents", "unused"]],
    ["both a dry run and a yes", [FIXTURE_FOLDER, "--database", "unused.sqlite", "--documents", "unused", "--dry-run", "--yes"]],
    ["an option it doesn't have", [FIXTURE_FOLDER, "--remote"]],
  ])("says how to use it, and imports nothing, when given %s", (_, args) => {
    const { code, error } = runImport(...args);
    expect(code).toBe(2);
    expect(error).toMatch(/Usage: npm run import/);
  });
});
