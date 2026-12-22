// The documents folder is shared ground: a sync client watches it, and the
// runner's edits land in it at any time (ADR 0005). These tests change the
// files underneath the tools, standing in for both.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  cpSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, relative } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { offSeason } from "./fixtures";
import {
  callTool,
  callToolExpectingError,
  connect,
  duringNextWrite,
  obsidian,
  resetDatabase,
  resetDocuments,
  serveFolder,
  storage,
} from "./mcp";
import { temporaryFolder } from "./temporary-folder";

beforeEach(resetDocuments);

/** Where a vault path is on disk. */
const onDisk = (path: string) => join(storage.documents, path);

/** The paths `list_documents` lists. */
async function listed(client: Awaited<ReturnType<typeof connect>>, prefix = ""): Promise<string[]> {
  const { documents } = await callTool(client, "list_documents", { prefix });
  return (documents as { path: string }[]).map(({ path }) => path);
}

/** Every file under `folder`, hidden ones included, as sorted paths in it. */
function files(folder: string): string[] {
  return readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(folder, join(entry.parentPath, entry.name)))
    .sort();
}

/** The permissions of a vault path. */
const mode = (path: string) => statSync(onDisk(path)).mode & 0o777;

/** A folder outside the vault, holding one file the tools must never reach. */
function outsideFolder(): string {
  const folder = temporaryFolder("outside");
  writeFileSync(join(folder, "private.md"), "synthetic secret");
  return folder;
}

describe("a write while the vault changes", () => {
  const path = "Programs/2031-01-synthetic/Logs/week-01.md";

  it("never creates over a file that appears after the check: it's a conflict, and the file stays", async () => {
    const client = await connect();
    duringNextWrite(() => obsidian.save(path, "# The runner's\n"));
    const result = await callTool(client, "write_document", { path, content: "# The coach's\n", create_only: true });
    expect(result).toMatchObject({ status: "conflict", content: "# The runner's\n" });
    expect(obsidian.read(path)).toBe("# The runner's\n");
    expect(await callTool(client, "read_document", { path })).toMatchObject({ version: result.version });
  });

  it("never creates through a symlink that appears after the check", async () => {
    const client = await connect();
    const outside = outsideFolder();
    duringNextWrite(() => symlinkSync(join(outside, "new.md"), onDisk("new.md")));
    expect(
      await callToolExpectingError(client, "write_document", { path: "new.md", content: "# Coach\n", create_only: true }),
    ).toMatch(/symlink/);
    duringNextWrite(() => symlinkSync(outside, onDisk("Races")));
    expect(
      await callToolExpectingError(client, "write_document", { path: "Races/new.md", content: "# Coach\n", create_only: true }),
    ).toMatch(/symlink/);
    expect(readdirSync(outside)).toEqual(["private.md"]);
  });

  it.each([
    ["saved in place", () => obsidian.save(path, "# The runner's\n"), "# The runner's\n"],
    [
      "replaced by the sync client",
      () => {
        writeFileSync(onDisk("incoming"), "# The runner's\n");
        renameSync(onDisk("incoming"), onDisk(path));
      },
      "# The runner's\n",
    ],
    ["deleted", () => obsidian.delete(path), null],
  ])("never updates a file %s after the check: it's a conflict, and the change stays", async (_, edit, now) => {
    const client = await connect();
    const { version } = await callTool(client, "write_document", { path, content: "# Before\n", create_only: true });
    duringNextWrite(edit);
    expect(
      await callTool(client, "write_document", { path, content: "# The coach's\n", expected_version: version }),
    ).toMatchObject({ status: "conflict", content: now });
    if (now === null) expect(await listed(client)).toEqual([]);
    else expect(obsidian.read(path)).toBe(now);
  });

  it("leaves nothing behind when it's a conflict", async () => {
    const client = await connect();
    duringNextWrite(() => obsidian.save(path, "# The runner's\n"));
    await callTool(client, "write_document", { path, content: "# The coach's\n", create_only: true });
    expect(files(storage.documents)).toEqual([path]);
  });
});

describe("a write", () => {
  const path = "Resources/synthetic.md";

  it("is staged under a hidden name inside the vault, and put in place whole", async () => {
    const client = await connect();
    const content = "# Synthetic\n".repeat(5000);
    let staged: string[] = [];
    const look = () => (staged = files(storage.documents).filter((file) => file !== path));

    duringNextWrite(() => {
      look();
      expect(existsSync(onDisk(path))).toBe(false);
    });
    const { version } = await callTool(client, "write_document", { path, content, create_only: true });
    expect(staged).toEqual([expect.stringMatching(/^\./)]);
    expect(files(storage.documents)).toEqual([path]);

    // A reader part-way through the old file still reads all of it: the file is replaced, not rewritten.
    const reader = openSync(onDisk(path), "r");
    onTestFinished(() => closeSync(reader));
    staged = [];
    duringNextWrite(() => {
      look();
      expect(readFileSync(join(storage.documents, staged[0]!), "utf8")).toBe("# Shorter\n");
      expect(obsidian.read(path)).toBe(content);
    });
    await callTool(client, "write_document", { path, content: "# Shorter\n", expected_version: version });
    expect(staged).toEqual([expect.stringMatching(/^\./)]);
    expect(readFileSync(reader, "utf8")).toBe(content);
    expect(obsidian.read(path)).toBe("# Shorter\n");
    expect(files(storage.documents)).toEqual([path]);
  });

  it("that a crash cut short leaves a file that's never listed, and that the next start clears away", async () => {
    const client = await connect();
    const crashed = temporaryFolder("crashed");
    // The folder as a crash would leave it, with the write staged and not yet in place.
    duringNextWrite(() => cpSync(storage.documents, crashed, { recursive: true }));
    await callTool(client, "write_document", { path, content: "# Synthetic\n", create_only: true });
    writeFileSync(join(crashed, "kept.md"), "# Kept\n");
    mkdirSync(join(crashed, ".obsidian"));
    writeFileSync(join(crashed, ".obsidian/app.json"), "{}");
    expect(files(crashed)).toHaveLength(3);

    // Left in the running server's folder, it isn't listed or readable.
    const [leftover] = files(crashed).filter((file) => file !== "kept.md" && !file.startsWith(".obsidian/"));
    obsidian.save(leftover!, "# Synthetic\n");
    expect(await listed(client)).toEqual([path]);
    expect(await callToolExpectingError(client, "read_document", { path: leftover! })).toMatch(/path/);

    const restarted = await connect(await serveFolder(crashed));
    expect(await listed(restarted)).toEqual(["kept.md"]);
    expect(files(crashed)).toEqual([".obsidian/app.json", "kept.md"]);
  });

  it("with the content that's already there changes nothing on disk", async () => {
    const client = await connect();
    const { version } = await callTool(client, "write_document", { path, content: "# Synthetic\n", create_only: true });
    const state = () =>
      ["", "Resources", path, ...readdirSync(storage.documents)].map((name) => {
        const { ino, mtimeNs, ctimeNs } = statSync(onDisk(name), { bigint: true });
        return { name, ino, mtimeNs, ctimeNs };
      });
    const before = state();
    expect(
      await callTool(client, "write_document", { path, content: "# Synthetic\n", expected_version: version }),
    ).toEqual({ status: "written", path, version });
    expect(state()).toEqual(before);
  });

  it("with what was read from a file that starts with a byte order mark changes nothing on disk either", async () => {
    const client = await connect();
    obsidian.save(path, "\uFEFF# Synthetic\n");
    const { content, version } = await callTool(client, "read_document", { path });
    const state = () => {
      const { ino, mtimeNs, ctimeNs } = statSync(onDisk(path), { bigint: true });
      return { ino, mtimeNs, ctimeNs };
    };
    const before = state();
    expect(await callTool(client, "write_document", { path, content, expected_version: version })).toEqual({ status: "written", path, version });
    expect(state()).toEqual(before);

    // Nor does an update take the mark away: it's the file's, and the tools never show it.
    await callTool(client, "write_document", { path, content: "# Changed\n", expected_version: version });
    expect(obsidian.read(path)).toBe("\uFEFF# Changed\n");
    expect(await callTool(client, "read_document", { path })).toMatchObject({ content: "# Changed\n" });
  });

  it("creates files and folders only this user can open", async () => {
    const client = await connect();
    obsidian.save("Resources/runner.md", "# Runner\n");
    chmodSync(onDisk("Resources/runner.md"), 0o644);
    chmodSync(onDisk("Resources"), 0o755);
    let staged: number[] = [];
    duringNextWrite(() => {
      const [file] = files(storage.documents).filter((file) => file.startsWith("."));
      staged = [mode(file!.split("/")[0]!), mode(file!)];
    });
    await callTool(client, "write_document", { path: "Programs/new/Plans/week.md", content: "# Plan\n", create_only: true });
    expect(staged).toEqual([0o700, 0o600]);
    expect(["Programs", "Programs/new", "Programs/new/Plans"].map(mode)).toEqual([0o700, 0o700, 0o700]);
    expect(mode("Programs/new/Plans/week.md")).toBe(0o600);

    const { version } = await callTool(client, "read_document", { path: "Resources/runner.md" });
    await callTool(client, "write_document", { path: "Resources/runner.md", content: "# Coach\n", expected_version: version });
    expect(mode("Resources/runner.md")).toBe(0o600);
    // The runner's own folder is left as it was.
    expect(mode("Resources")).toBe(0o755);
  });
});

describe("a symlink in the vault", () => {
  it("is never followed: not to a file, a folder, or nothing", async () => {
    const client = await connect();
    const outside = outsideFolder();
    mkdirSync(onDisk("Resources"));
    symlinkSync(outside, onDisk("Resources/linked"));
    symlinkSync(join(outside, "private.md"), onDisk("Resources/file.md"));
    symlinkSync(join(outside, "new.md"), onDisk("Resources/dangling.md"));
    obsidian.save("Resources/real.md", "# Synthetic\n");
    const { version } = await callTool(client, "read_document", { path: "Resources/real.md" });

    for (const path of [
      "Resources/linked/private.md",
      "Resources/linked/new.md",
      "Resources/linked/deeper/new.md",
      "Resources/file.md",
      "Resources/dangling.md",
    ]) {
      const args = { path, content: "# Coach\n" };
      for (const error of [
        await callToolExpectingError(client, "read_document", { path }),
        await callToolExpectingError(client, "write_document", { ...args, create_only: true }),
        await callToolExpectingError(client, "write_document", { ...args, expected_version: version }),
      ]) {
        expect(error).toMatch(/symlink/);
        expect(error).not.toContain(outside);
        expect(error).not.toContain("synthetic secret");
      }
    }
    expect(readdirSync(outside)).toEqual(["private.md"]);
    expect(readFileSync(join(outside, "private.md"), "utf8")).toBe("synthetic secret");

    expect(await listed(client)).toEqual(["Resources/real.md"]);
    for (const prefix of ["Resources/linked/", "Resources/linked/pri"]) {
      expect(await callToolExpectingError(client, "list_documents", { prefix })).toMatch(/symlink/);
    }
  });
});

describe("a file that isn't a document", () => {
  const LIMIT = 1024 * 1024;

  it("is left out of listings and never read or written: too large, not UTF-8, or not a regular file", async () => {
    const client = await connect();
    obsidian.save("largest.md", "x".repeat(LIMIT));
    obsidian.save("too-large.md", "x".repeat(LIMIT + 1));
    writeFileSync(onDisk("not-text.md"), Buffer.from([0x23, 0x20, 0xff, 0xfe]));
    execFileSync("mkfifo", [onDisk("pipe.md")]);
    mkdirSync(onDisk("folder.md"));

    expect(await listed(client)).toEqual(["largest.md"]);
    const { version } = await callTool(client, "read_document", { path: "largest.md" });
    for (const [path, problem] of [
      ["too-large.md", /1 MiB/],
      ["not-text.md", /UTF-8/],
      ["pipe.md", /regular file/],
    ] as const) {
      expect(await callToolExpectingError(client, "read_document", { path })).toMatch(problem);
      for (const condition of [{ create_only: true }, { expected_version: version }]) {
        expect(await callToolExpectingError(client, "write_document", { path, content: "# Coach\n", ...condition })).toMatch(problem);
      }
    }
    expect(
      await callToolExpectingError(client, "write_document", { path: "folder.md", content: "# Coach\n", create_only: true }),
    ).toMatch(/folder/);
    expect(readFileSync(onDisk("too-large.md"))).toHaveLength(LIMIT + 1);
    expect([...readFileSync(onDisk("not-text.md"))]).toEqual([0x23, 0x20, 0xff, 0xfe]);
  });

  it("can't be made by a write either", async () => {
    const client = await connect();
    const create = (content: string) => ({ path: "Resources/new.md", content, create_only: true });
    expect(await callToolExpectingError(client, "write_document", create("é".repeat(LIMIT / 2) + "x"))).toMatch(/1 MiB/);
    // Half of a surrogate pair: UTF-8 can't hold it.
    expect(await callToolExpectingError(client, "write_document", create("# \ud83d\n"))).toMatch(/UTF-8/);
    expect(await listed(client)).toEqual([]);

    const { version } = await callTool(client, "write_document", create("é".repeat(LIMIT / 2)));
    expect(
      await callToolExpectingError(client, "write_document", {
        path: "Resources/new.md",
        content: "x".repeat(LIMIT + 1),
        expected_version: version,
      }),
    ).toMatch(/1 MiB/);
    expect(await callTool(client, "read_document", { path: "Resources/new.md" })).toMatchObject({ version });
  });
});

describe("a new document's path", () => {
  const create = (path: string) => ({ path, content: "# Coach\n", create_only: true });

  it("is refused if it differs only by case from one that's there, in a folder's name or its own", async () => {
    const client = await connect();
    obsidian.save("Programs/Plans/Week-01.md", "# Runner\n");
    obsidian.save("Resources/caf\u00e9.md", "# Runner\n");
    obsidian.save("Resources/Chart.MD", "not a document, but a phone would still mix them up");
    const before = files(storage.documents);
    for (const [path, existing] of [
      ["Programs/Plans/week-01.md", "Programs/Plans/Week-01.md"],
      ["Programs/plans/week-02.md", "Programs/Plans"],
      ["programs/Logs/week-01.md", "Programs"],
      ["Resources/CAF\u00c9.md", "Resources/caf\u00e9.md"],
      // The same letter, spelled as e and a combining accent.
      ["Resources/cafe\u0301.md", "Resources/caf\u00e9.md"],
      ["Resources/chart.md", "Resources/Chart.MD"],
    ] as const) {
      expect(await callToolExpectingError(client, "write_document", create(path))).toContain(`"${existing}"`);
    }
    expect(files(storage.documents)).toEqual(before);
    expect(readdirSync(onDisk("Programs"))).toEqual(["Plans"]);

    expect(await callTool(client, "write_document", create("Programs/Plans/Week-02.md"))).toMatchObject({ status: "written" });
  });

  it("is refused if one that differs only by case appears after the check", async () => {
    const client = await connect();
    duringNextWrite(() => obsidian.save("races/2031-05-01-synthetic.md", "# Runner\n"));
    expect(
      await callToolExpectingError(client, "write_document", create("Races/2031-05-01-synthetic.md")),
    ).toContain('"races"');
    expect(files(storage.documents)).toEqual(["races/2031-05-01-synthetic.md"]);
  });

  it.each([
    ...[..."<>:\"|?*"].map((character) => [`has ${character}, which other filesystems refuse`, `Resources/a${character}b.md`]),
    ...["#", "^", "[", "]", "%%"].map((character) => [`has ${character}, which breaks Obsidian's links`, `Resources/a${character}b.md`]),
    ["has one in a folder's name", "Programs/2031: base/plan.md"],
    ["has a folder ending in a dot", "Programs/base./plan.md"],
    ["has a folder ending in a space", "Programs/base /plan.md"],
    ["has a name starting with a space", "Resources/ plan.md"],
    ["has a name ending in a space", "Resources/plan .md"],
    ["is a name Windows keeps for a device", "Resources/aux.md"],
    ["is a name Windows keeps for a device", "Con/plan.md"],
    ["is longer than a file name can be", `Resources/${"\u00e9".repeat(127)}.md`],
    ["can't be stored", "Resources/a\ud83db.md"],
  ])("is refused if it %s: %j", async (_, path) => {
    const client = await connect();
    expect(await callToolExpectingError(client, "write_document", create(path))).toMatch(/path/);
    expect(files(storage.documents)).toEqual([]);
  });

  it("may be anything every device accepts", async () => {
    const client = await connect();
    const paths = ["Races/Caf\u00e9 5K (rainy), 100% & done!.md", "Resources/console.md", `Resources/${"x".repeat(252)}.md`];
    for (const path of paths) {
      expect(await callTool(client, "write_document", create(path))).toMatchObject({ status: "written" });
    }
    expect(await listed(client)).toEqual(paths);
  });

  it("doesn't matter once the document exists: the runner's own is read and updated under its name", async () => {
    const client = await connect();
    const path = "Resources/Why? #1.md";
    obsidian.save(path, "# Runner\n");
    obsidian.save("Resources/why? #1.md", "# Another\n");
    expect(await listed(client)).toContain(path);
    const { version } = await callTool(client, "read_document", { path });
    expect(
      await callTool(client, "write_document", { path, content: "# Merged\n", expected_version: version }),
    ).toMatchObject({ status: "written" });
    expect(obsidian.read(path)).toBe("# Merged\n");
  });
});

describe("the tools", () => {
  it("have no way to delete or rename a document", async () => {
    const client = await connect();
    const { tools } = await client.listTools();
    // The tools that delete are for records, and the only ones for documents list, read and write.
    expect(tools.map(({ name }) => name).filter((name) => /delete|remove|rename|move/.test(name)).sort()).toEqual([
      "delete_body_comp_scan",
      "delete_check_in",
      "delete_race_result",
      "delete_run",
      "delete_strength_session",
    ]);
    expect(tools.map(({ name }) => name).filter((name) => name.includes("document")).sort()).toEqual([
      "list_documents",
      "read_document",
      "write_document",
    ]);
  });

  it("keep a race's narrative when its Race Result is deleted", async () => {
    await resetDatabase();
    const client = await connect();
    const path = "Races/synthetic-10k.md";
    await callTool(client, "write_document", { path, content: "# Synthetic 10K\n", create_only: true });
    await callTool(client, "upsert_program", offSeason);
    const { raceResult } = (await callTool(client, "log_race_result", {
      date: offSeason.startDate,
      name: "Synthetic 10K",
      distance: "10K",
      officialTime: "50:00",
      narrativePath: path,
    })) as { raceResult: { id: number } };
    await callTool(client, "delete_race_result", { id: raceResult.id });
    expect(await listed(client)).toEqual([path]);
  });

  // Root can open anything.
  it.skipIf(process.getuid?.() === 0)("say what went wrong on disk without saying where the vault is", async () => {
    const client = await connect();
    obsidian.save("Resources/locked/plan.md", "# Synthetic\n");
    chmodSync(onDisk("Resources/locked"), 0);
    onTestFinished(() => chmodSync(onDisk("Resources/locked"), 0o700));
    const path = "Resources/locked/plan.md";
    for (const [tool, args] of [
      ["read_document", { path }],
      ["write_document", { path, content: "# Coach\n", create_only: true }],
      ["list_documents", {}],
    ] as const) {
      const error = await callToolExpectingError(client, tool, args);
      expect(error).toMatch(/documents folder.*EACCES/);
      expect(error).not.toMatch(/\/proc|ai-running-coach-test/);
    }
  });

  it("fail while the vault is missing, and don't start another in its place", async () => {
    const client = await connect();
    obsidian.save("kept.md", "# Synthetic\n");
    renameSync(storage.documents, `${storage.documents}-away`);
    const back = () => existsSync(`${storage.documents}-away`) && renameSync(`${storage.documents}-away`, storage.documents);
    onTestFinished(() => void back());
    for (const [tool, args] of [
      ["list_documents", {}],
      ["write_document", { path: "new.md", content: "# Coach\n", create_only: true }],
    ] as const) {
      const error = await callToolExpectingError(client, tool, args);
      expect(error).toMatch(/documents folder doesn't exist/);
      expect(error).not.toContain(storage.documents);
    }
    expect(existsSync(storage.documents)).toBe(false);
    back();
    expect(await listed(client)).toEqual(["kept.md"]);
  });
});
