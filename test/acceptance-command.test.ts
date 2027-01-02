// `npm run acceptance`, as a process of its own, with stand-ins for the coach
// and the runner. The home directory, the temporary folder and the configured
// stores are made up too, and the checkout is a copy: runs are kept with it.
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { configuredStores } from "../acceptance/configured";
import { connectTo, type ThrowawayServer } from "../acceptance/throwaway";
import { GIT_ENV, type Repo, repoIn } from "./git";
import { callTool, connect, url } from "./mcp";
import { replaying, shell, type Turn } from "./stand-ins";
import { temporaryFolder } from "./temporary-folder";

const REPO = join(import.meta.dirname, "..");
const TRACER = "run-with-its-shoe";
const recording = JSON.parse(readFileSync(join(REPO, `test/fixtures/sessions/${TRACER}.json`), "utf8")) as Turn[];

let checkout: Repo;
let folder: string;
let temporary: string;
let report: string;
let walkthrough: string;

beforeEach(() => {
  folder = temporaryFolder("acceptance");
  temporary = join(folder, "tmp");
  mkdirSync(temporary);
  report = join(folder, "results/report.md");
  walkthrough = join(folder, "results/walkthrough.md");
  checkout = checkoutIn(join(folder, "checkout"));
});

/** A checkout with all the command needs, on a branch that has nothing of its own yet. */
function checkoutIn(at: string): Repo {
  for (const part of ["acceptance", "migrations", "service", "src", "package.json", "tsconfig.json"]) {
    cpSync(join(REPO, part), join(at, part), { recursive: true });
  }
  symlinkSync(join(REPO, "node_modules"), join(at, "node_modules"));
  const repo = repoIn(at);
  repo.write(".gitignore", "node_modules\n.scratch/\n");
  repo.commit();
  repo.git("checkout", "--quiet", "-b", "work");
  return repo;
}

/** Starts the command in the checkout. `env` is all it has besides PATH, a home directory and a temporary folder. */
function start(args: string[], env: Record<string, string> = {}, cwd = checkout.folder) {
  const child = spawn(process.execPath, ["--import", "tsx", "acceptance/main.ts", ...args], {
    cwd,
    env: { PATH: process.env.PATH, ...GIT_ENV, HOME: join(folder, "home"), TMPDIR: temporary, ...env },
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (data: string) => (output += data));
  const ended = new Promise<{ code: number | null; output: string }>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve({ code, output }));
  });
  return { child, ended };
}

/** What a run left in the folder `at`. tsx keeps its cache in the temporary folder. */
const leftIn = (at: string) => readdirSync(at).filter((name) => !name.startsWith("tsx-"));

const withStandIns = ({ coach, runner } = replaying(recording)) => ["--coach", coach, "--runner", runner, "--report", report];

describe("npm run acceptance", () => {
  it("runs one scenario by name, and writes its Acceptance Report and the Walkthrough beside it", async () => {
    const { code, output } = await start([TRACER, ...withStandIns()]).ended;
    expect(output).toContain("✅ Passed: A Run reported with its Shoe");
    expect(output).toContain(`The Acceptance Report is in ${report}\nThe Walkthrough is in ${walkthrough}`);
    expect(readFileSync(walkthrough, "utf8")).toMatch(/^# Walkthrough\n\n\*\*0 of 1 Acceptance Scenario passed\*\* on commit /);
    // Both are also with the runs themselves, which a removed worktree doesn't take with it.
    const kept = join(checkout.folder, ".git/acceptance-runs", checkout.git("rev-parse", "HEAD"));
    expect(output).toContain(`Both are kept in ${kept} too`);
    expect(readFileSync(join(kept, "report.md"), "utf8")).toBe(readFileSync(report, "utf8"));
    expect(readFileSync(join(kept, "walkthrough.md"), "utf8")).toBe(readFileSync(walkthrough, "utf8"));
    expect(code).toBe(0);
    expect(readFileSync(report, "utf8")).toContain("| A Run reported with its Shoe | ✅ Passed ⚠️ stand-ins for the coach and the runner |");
    expect(leftIn(temporary)).toEqual([]);
  });

  it("exits with 1 when a scenario fails", async () => {
    const { code, output } = await start([TRACER, ...withStandIns({ ...replaying(recording), coach: shell("exit 3") })]).ended;
    expect(output).toContain("❌ Failed: A Run reported with its Shoe");
    expect(code).toBe(1);
    expect(readFileSync(report, "utf8")).toContain("❌ Failed");
  });

  it("says which scenarios there are when it doesn't know the name", async () => {
    const { code, output } = await start(["run-with-its-sock", ...withStandIns()]).ended;
    expect(output).toContain("There's no scenario called run-with-its-sock.");
    expect(output).toContain(TRACER);
    expect(code).toBe(1);
  });

  it("says in its help what a judge is needed for", async () => {
    const { output } = await start(["--help"]).ended;
    for (const what of ["conversation", "judged", "before the runner"]) expect(output.split("--judge <program>  ")[1]!.split("--report")[0]).toContain(what);
  });

  it("says how it's used when it isn't told who plays the coach", async () => {
    const { code, output } = await start([TRACER]).ended;
    expect(output).toContain("Usage: npm run acceptance");
    expect(code).toBe(2);
  });

  it("ends a scenario at the limits it's given", async () => {
    const { code, output } = await start([TRACER, ...withStandIns(), "--max-turns", "2"]).ended;
    expect(output).toContain("❌ Failed");
    expect(code).toBe(1);
    expect(readFileSync(report, "utf8")).toContain("The scenario reached its turn limit (2 turns).");
  });

  it("refuses a limit that isn't one", async () => {
    const { code, output } = await start([TRACER, ...withStandIns(), "--max-dollars", "none"]).ended;
    expect(output).toContain('--max-dollars has to be a number above 0, not "none".');
    expect(code).toBe(2);
  });

  /** Starts a run whose coach never ends its turn, and returns once it's at it, with a function that says whether it still is. */
  async function underway(args = [TRACER]) {
    const pid = join(folder, "pid");
    const run = start([...args, ...withStandIns({ ...replaying(recording), coach: shell(`echo $$ > "${pid}.part"; mv "${pid}.part" "${pid}"; exec sleep 60`) })]);
    await vi.waitFor(() => expect(existsSync(pid)).toBe(true), 15_000);
    const coachRuns = () => {
      try {
        return process.kill(Number(readFileSync(pid, "utf8")), 0);
      } catch {
        return false;
      }
    };
    return { ...run, coachRuns };
  }

  it.each([
    ["SIGINT", 130],
    ["SIGTERM", 143],
    ["SIGHUP", 129],
  ] as const)("stops the coach and removes its stores when it's cut off by %s", async (signal, exitCode) => {
    const { child, ended, coachRuns } = await underway();
    child.kill(signal);
    expect((await ended).code).toBe(exitCode);
    await vi.waitFor(() => expect(coachRuns()).toBe(false));
    expect(leftIn(temporary)).toEqual([]);
  });

  it("does so too when it can't write the Acceptance Report, and says that it can't", async () => {
    const { child, ended, coachRuns } = await underway();
    mkdirSync(report, { recursive: true });
    child.kill("SIGTERM");
    const { code, output } = await ended;
    expect(output).toContain("The Acceptance Report and the Walkthrough couldn't be written");
    expect(code).toBe(143);
    await vi.waitFor(() => expect(coachRuns()).toBe(false));
    expect(leftIn(temporary)).toEqual([]);
  });

  it("plays nothing if the Acceptance Report can't be written where it's to go", async () => {
    mkdirSync(report, { recursive: true });
    const { code, output } = await start([TRACER, ...withStandIns({ ...replaying(recording), coach: shell(`touch "${join(folder, "played")}"`) })]).ended;
    expect(output).toContain(`The Acceptance Report can't be written to ${report}`);
    expect(code).toBe(1);
    expect(existsSync(join(folder, "played"))).toBe(false);
    expect(existsSync(join(checkout.folder, ".git/acceptance-runs"))).toBe(false);
  });
});

describe("the runs on the branch's commit", () => {
  const passing = () => withStandIns();
  const failing = () => withStandIns({ ...replaying(recording), coach: shell("exit 3") });
  const written = () => readFileSync(report, "utf8");
  /** The Acceptance Report's rows, without what the runs took, and without the mark that they all have here. */
  const rows = () =>
    [...written().matchAll(/^\| (A Run .*?) \| (.*?) \|/gm)].map(([, title, verdict]) => {
      expect(verdict).toContain("stand-ins for the coach and the runner");
      return `${title}: ${verdict!.replace(/( ⚠️|,) stand-ins for the coach and the runner/, "")}`;
    });

  it("are all in the Acceptance Report, a rerun beside the earlier one", async () => {
    await start([TRACER, ...failing()]).ended;
    const { code } = await start([TRACER, ...passing()]).ended;
    expect(code).toBe(0);
    expect(rows()).toEqual([
      "A Run reported with its Shoe (Acceptance Run 1 of 2): ❌ Failed",
      "A Run reported with its Shoe (Acceptance Run 2 of 2): ✅ Passed",
    ]);
    expect(written()).toContain(checkout.git("rev-parse", "HEAD").slice(0, 7));
    const [, first, second] = written().split(/^## A Run .*$/m);
    expect(first).toContain("the coach ended with exit code 3");
    expect(second).toContain("> It's recorded: 4.2 miles");
    // The failing coach called nothing. The other's calls, and what they changed, are kept with its run.
    expect(first).toContain("### The tools the coach called\n\nIt called none.");
    expect(second).toMatch(/### The tools the coach called\n[^]*log_run[^]*### What changed in the Athlete Record\n[^]*\+ runs: /);
    // Neither counts, as both had stand-ins, so the Walkthrough has the last one and names them both.
    const short = readFileSync(walkthrough, "utf8");
    expect(short).toContain("### ➖ A Run reported with its Shoe (not verified)");
    expect(short).toContain("⚠️ Not counted: Acceptance Run 1 of 2, which failed (stand-ins for the coach and the runner).\n⚠️ Not counted: Acceptance Run 2 of 2, which passed (");
    expect(short).toContain("**Acceptance Run 2 of 2:**\n\n- ✅ ");
    expect(short).not.toContain("log_run");
  });

  it("don't have those of an earlier commit", async () => {
    await start([TRACER, ...failing()]).ended;
    checkout.commit();
    await start([TRACER, ...passing()]).ended;
    expect(rows()).toEqual(["A Run reported with its Shoe: ✅ Passed"]);
  });

  it("are marked if the checkout had changes that aren't committed", async () => {
    checkout.write("notes.txt", "Not committed\n");
    await start([TRACER, ...passing()]).ended;
    checkout.git("clean", "--quiet", "--force");
    await start([TRACER, ...passing()]).ended;
    expect(rows()).toEqual([
      "A Run reported with its Shoe (Acceptance Run 1 of 2): ✅ Passed ⚠️ not on the commit alone",
      "A Run reported with its Shoe (Acceptance Run 2 of 2): ✅ Passed",
    ]);
    const [, first, second] = written().split(/^## A Run .*$/m);
    expect(first).toContain("Played with changes that aren't in the commit");
    expect(second).not.toContain("Played with changes");
  });

  it("are marked if the checkout changed while they were played", async () => {
    const { coach, runner } = replaying(recording);
    const editing = shell(`echo Edited > "${join(checkout.folder, "notes.txt")}"; exec "${coach}"`);
    await start([TRACER, ...withStandIns({ coach: editing, runner })]).ended;
    expect(rows()).toEqual(["A Run reported with its Shoe: ✅ Passed ⚠️ not on the commit alone"]);
  });

  it("are all marked if the files had changes when they were read, though those were gone by the time the later ones were played", async () => {
    const file = `acceptance/scenarios/${TRACER}.yaml`;
    checkout.write("acceptance/scenarios/zz-another.yaml", readFileSync(join(REPO, file), "utf8").replace("A Run reported", "A Run once more reported"));
    checkout.commit();
    checkout.write("acceptance/scenarios/zz-another.yaml", `${readFileSync(join(checkout.folder, "acceptance/scenarios/zz-another.yaml"), "utf8")}# Loosened\n`);
    const { coach, runner } = replaying(recording);
    const reverting = shell(`git -C "${checkout.folder}" checkout --quiet -- acceptance; exec "${coach}"`);
    await start([TRACER, "zz-another", ...withStandIns({ coach: reverting, runner })]).ended;
    expect(checkout.git("status", "--porcelain")).toBe("");
    expect(rows()).toEqual([
      "A Run reported with its Shoe: ✅ Passed ⚠️ not on the commit alone",
      "A Run once more reported with its Shoe: ✅ Passed ⚠️ not on the commit alone",
    ]);
  });

  it("say which had other limits or named models, a kept one too", async () => {
    await start([TRACER, ...passing(), "--max-dollars", "100", "--coach-model", "claude-some-model"]).ended;
    await start([TRACER, ...passing()]).ended;
    expect(rows()).toEqual([
      "A Run reported with its Shoe (Acceptance Run 1 of 2): ✅ Passed, a model named for the coach, other limits",
      "A Run reported with its Shoe (Acceptance Run 2 of 2): ✅ Passed",
    ]);
    const [, first, second] = written().split(/^## A Run .*$/m);
    expect(first).toContain("It may take 60 turns, 15 minutes and $100.00.");
    expect(second).toContain("It may take 60 turns, 15 minutes and $3.00.");
  });

  it("include one that was cut off", async () => {
    const { child, ended } = start([TRACER, ...withStandIns({ ...replaying(recording), coach: shell("touch started; exec sleep 60") })]);
    await vi.waitFor(() => expect(readdirSync(temporary, { recursive: true }).some((path) => String(path).endsWith("/coach/started"))).toBe(true), 15_000);
    child.kill("SIGTERM");
    await ended;
    expect(rows()).toEqual(["A Run reported with its Shoe: ❌ Failed ⚠️ cut off"]);
    expect(written()).toContain("The Acceptance Run was cut off");
    // With the same parts as any other, and the session as far as it got.
    for (const part of ["The runner's brief", "The conversation", "The tools the coach called", "What changed in the Athlete Record", "Expectations"]) {
      expect(written()).toContain(`### ${part}\n`);
    }
    expect(written()).toContain("> Hi! Just back from my run");
    expect(written()).toContain("#### Not checked (record)");
    await start([TRACER, ...passing()]).ended;
    expect(rows()).toEqual([
      "A Run reported with its Shoe (Acceptance Run 1 of 2): ❌ Failed ⚠️ cut off",
      "A Run reported with its Shoe (Acceptance Run 2 of 2): ✅ Passed",
    ]);
  });

  it("say of one that had reached a limit before it was cut off that it had, beside that", async () => {
    const tracer = readFileSync(join(REPO, `acceptance/scenarios/${TRACER}.yaml`), "utf8");
    checkout.write(`acceptance/scenarios/${TRACER}.yaml`, `${tracer}  - conversation: The coach said that the run is recorded\n`);
    checkout.commit();
    const judging = join(folder, "judging");
    const { child, ended } = start([TRACER, ...passing(), "--judge", shell(`touch "${judging}"; exec sleep 60`), "--max-turns", "2"]);
    await vi.waitFor(() => expect(existsSync(judging)).toBe(true), 15_000);
    child.kill("SIGINT");
    await ended;
    expect(written()).toContain("| ❌ Failed ⚠️ cut off, ");
    expect(written()).toContain("**The scenario wasn't played to its end.** The scenario reached its turn limit (2 turns). After that, the Acceptance Run was cut off.");
    // What was found by then is there too.
    expect(written()).toContain("#### ❌ Failed (record)");
    expect(written()).toContain("#### Not checked (conversation, judged)");
  });

  it("don't call it cut off if the command itself failed, but say what went wrong", async () => {
    // There was no such day, and the server can't be started with it.
    const file = `acceptance/scenarios/${TRACER}.yaml`;
    checkout.write(file, `${readFileSync(join(REPO, file), "utf8")}last good backup: 999999999999 days ago\n`);
    checkout.commit();
    const { code, output } = await start([TRACER, ...passing()]).ended;
    expect(output).toContain("Invalid time value");
    expect(code).toBe(1);
    expect(rows()).toEqual(["A Run reported with its Shoe: ❌ Failed ⚠️ the command failed"]);
    expect(written()).toContain("**The scenario wasn't played to its end.** The command failed: Invalid time value\n");
    expect(written()).not.toContain("cut off");
  });

  it("say of one whose session had broken off that it had, if the command fails after that", async () => {
    const { coach, runner } = replaying(recording);
    const removing = shell(`rm -rf "${temporary}"; exec "${coach}"`);
    await start([TRACER, ...withStandIns({ coach: removing, runner })]).ended;
    expect(rows()).toEqual(["A Run reported with its Shoe: ❌ Failed ⚠️ the command failed"]);
    expect(written()).toMatch(/The session broke off: the runner couldn't be started \(ENOENT\)\. After that, the command failed: ENOENT/);
    expect(written()).not.toContain(temporary);
  });

  it("don't say what one cost that was cut off before anybody had said so", async () => {
    const { child, ended } = start([TRACER, ...withStandIns({ ...replaying(recording), runner: shell("touch started; exec sleep 60") })]);
    await vi.waitFor(() => expect(readdirSync(temporary, { recursive: true }).some((path) => String(path).endsWith("/runner/started"))).toBe(true), 15_000);
    child.kill("SIGTERM");
    await ended;
    expect(written()).toMatch(/\| ❌ Failed ⚠️ cut off, [^|]* \| – \| at least 0 \|/);
  });

  it("include one that was killed, or is still going, marked as that", async () => {
    const { child, ended } = start([TRACER, ...withStandIns({ ...replaying(recording), coach: shell("touch started; exec sleep 3") })]);
    await vi.waitFor(() => expect(readdirSync(temporary, { recursive: true }).some((path) => String(path).endsWith("/coach/started"))).toBe(true), 15_000);
    child.kill("SIGKILL");
    await ended;
    await start([TRACER, ...passing()]).ended;
    expect(rows()).toEqual([
      "A Run reported with its Shoe (Acceptance Run 1 of 2): ❌ Failed ⚠️ killed or still going",
      "A Run reported with its Shoe (Acceptance Run 2 of 2): ✅ Passed",
    ]);
  });

  it("include one that was kept before it was noted how each was played, and say that of it", async () => {
    const kept = {
      scenario: { id: TRACER, name: "A Run reported with its Shoe" },
      verdict: "passed",
      usage: { cost: 0.29, turns: 6, seconds: 40 },
      uncommitted: false,
      section: "✅ Passed, a while ago",
    };
    checkout.write(`.git/acceptance-runs/${checkout.git("rev-parse", "HEAD")}/2020-01-01T00-00-00.000Z-1.json`, JSON.stringify(kept));
    const { code, output } = await start([TRACER, ...passing()]).ended;
    expect(output).toContain("✅ Passed");
    expect(code).toBe(0);
    expect(written()).toContain("| A Run reported with its Shoe (Acceptance Run 1 of 2) | ✅ Passed ⚠️ no word on how it was played | $0.29 | 6 | 40s |");
    expect(written()).toContain("✅ Passed, a while ago");
  });

  it("don't have one that never began, because a scenario needs a judge and there's none", async () => {
    const tracer = readFileSync(join(REPO, `acceptance/scenarios/${TRACER}.yaml`), "utf8");
    checkout.write("acceptance/scenarios/zz-judged.yaml", `${tracer}  - conversation: The coach said that the run is recorded\n`);
    const { code, output } = await start(passing()).ended;
    expect(output).toContain("Give --judge, the program that decides what code can't. These scenarios need it: ");
    expect(output).toContain(", zz-judged.");
    expect(code).toBe(1);
    expect(existsSync(report)).toBe(false);
    expect(existsSync(join(checkout.folder, ".git/acceptance-runs"))).toBe(false);
  });

  it("include those made in another worktree", async () => {
    const other = join(folder, "other");
    checkout.git("worktree", "add", "--quiet", "--detach", other);
    symlinkSync(join(REPO, "node_modules"), join(other, "node_modules"));
    await start([TRACER, ...failing()], {}, other).ended;
    checkout.git("worktree", "remove", "--force", other);
    await start([TRACER, ...passing()]).ended;
    expect(rows()).toHaveLength(2);
  });

  it("leave nothing in the checkout, and nothing about the machine in the Acceptance Report", async () => {
    checkout.write(`acceptance/scenarios/${TRACER}.yaml`, readFileSync(join(REPO, `acceptance/scenarios/${TRACER}.yaml`), "utf8").replace("4 easy miles", "4 miles"));
    checkout.commit();
    await start([TRACER, ...failing()]).ended;
    expect(checkout.git("status", "--porcelain")).toBe("");
    expect(written()).toMatch(/^# Acceptance Report\n\n## Scenarios changed on this branch\n[^]*-.*4 easy miles\.\n[^]*## Every Acceptance Run\n/);
    expect(written()).not.toContain(folder);
    expect(written()).not.toContain(hostname());
  });

  it("are kept, marked, where there's no git repo", async () => {
    rmSync(join(checkout.folder, ".git"), { recursive: true });
    await start([TRACER, ...failing()]).ended;
    await start([TRACER, ...passing()]).ended;
    expect(rows()).toHaveLength(2);
    expect(written()).toContain("These Acceptance Runs weren't made on a commit.");
    expect(written()).toContain("It can't be told whether scenarios changed.");
  });
});

describe("the configured stores", () => {
  /** Checks that the command refuses to make its stores in the folder `at`. */
  const refused = async (at: string, env: Record<string, string> = {}) => {
    mkdirSync(at, { recursive: true });
    const { code, output } = await start([TRACER, ...withStandIns()], { ...env, TMPDIR: at }).ended;
    expect(output).toContain("refuses to run");
    expect(code).toBe(1);
    expect(leftIn(at)).toEqual([]);
    expect(existsSync(report)).toBe(false);
  };

  it("are refused when the environment names them", async () => {
    const env = { COACH_DATABASE: join(folder, "database/record.sqlite"), COACH_DOCUMENTS: join(folder, "vault") };
    await refused(join(folder, "vault/tmp"), env);
    await refused(join(folder, "database"), env);
  });

  it("are refused when the installed service's configuration names them", async () => {
    const file = join(folder, "home/.config/ai-running-coach/coach.conf");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `COACH_DATABASE=${join(folder, "database/record.sqlite")}\nCOACH_DOCUMENTS=${join(folder, "vault")}\n`);
    await refused(join(folder, "vault"));
  });

  it("are also the ones the checkout's .env names, from the checkout", () => {
    writeFileSync(join(folder, ".env"), "COACH_DATABASE=.local/record.sqlite\nCOACH_DOCUMENTS=.local/vault\n");
    expect(configuredStores({}, folder, join(folder, "no.conf"))).toEqual([
      { database: join(folder, ".local/record.sqlite"), documents: join(folder, ".local/vault") },
    ]);
  });
});

it("refuses a server the run didn't start, before it writes anything there", async () => {
  const another = { url, folder: () => folder, close: async () => {} } as Partial<ThrowawayServer> as ThrowawayServer;
  await expect(connectTo(another)).rejects.toThrow("didn't start");
  expect(await callTool(await connect(), "list_documents")).toMatchObject({ documents: [] });
});
