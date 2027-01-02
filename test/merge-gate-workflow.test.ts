// The Merge Gate as GitHub Actions runs it: the workflow file, and the program
// it starts, against a stand-in for GitHub's API.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { parse } from "yaml";
import { temporaryFolder } from "./temporary-folder";

const REPO = join(import.meta.dirname, "..");
const workflow = parse(readFileSync(join(REPO, ".github/workflows/merge-gate.yml"), "utf8"));
const [jobId] = Object.keys(workflow.jobs);
const job = workflow.jobs[jobId!];

type File = { filename: string; status: string; previous_filename?: string };
type IssueEvent = { event: string; created_at: string; label?: { name: string } };
type Push = { activity_type: string; timestamp: string; before: string; after: string };
type GitHub = {
  files: File[];
  labels?: string[];
  head?: string;
  base?: string;
  headRepo?: string | null;
  /** The pull request's issue events, oldest first. */
  events?: IssueEvent[];
  /** What happened to its branch, newest first. */
  pushes?: Push[];
  /** How many times the newest of those is missing before GitHub shows it. */
  pushMissing?: number;
  /** What GitHub answers about the branch's activity. */
  activityAnswer?: number;
  labelAnswer?: number;
  broken?: boolean;
};

const doc = (i = 0): File => ({ filename: `docs/${i}.md`, status: "modified" });
const server: File = { filename: "src/server.ts", status: "modified" };

const NONE = "0".repeat(40);
const at = (minute: number) => new Date(Date.UTC(2027, 0, 2, 12, minute)).toISOString().replace(".000", "");
const labeled = (minute: number, name = "owner-approved"): IssueEvent => ({ event: "labeled", created_at: at(minute), label: { name } });
const pushed = (minute: number, before: string, after: string): Push => ({ activity_type: "push", timestamp: at(minute), before, after });
/** Commit "b", pushed at 12:10 to a branch that was made at 12:01. */
const PUSHES = [pushed(10, "a", "b"), { ...pushed(1, NONE, "a"), activity_type: "branch_creation" }];
/** The server changed, and the label on it was put on after commit "b" arrived, or before. */
const released = { files: [server], labels: ["owner-approved"], events: [labeled(20)] };
const releasedBefore = { ...released, events: [labeled(5)] };

/** The pull request's branch, with a character that means something in a URL. */
const BRANCH = "docs/a&b";

/** Starts a stand-in for GitHub with one pull request, number 7, as its API docs describe the answers. */
async function gitHub({ files, labels = [], head = "b", base = "main", headRepo = "robin/coach", events = [], pushes = PUSHES, pushMissing = 0, activityAnswer = 200, labelAnswer = 200, broken = false }: GitHub) {
  const changes: string[] = [];
  const unauthorized: string[] = [];
  let activityReads = 0;
  const http = createServer((request, response) => {
    const url = new URL(request.url!, "http://github");
    const answer = (body: unknown, status = 200) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    if (request.headers.authorization !== "Bearer a-token") unauthorized.push(url.pathname);
    if (request.method !== "GET") {
      changes.push(`${request.method} ${url.pathname}`);
      return answer(labelAnswer === 200 ? [] : { message: "Label does not exist" }, labelAnswer);
    }
    if (broken) return answer({ message: "Server Error" }, 502);
    const perPage = Number(url.searchParams.get("per_page") ?? 30);
    const page = Number(url.searchParams.get("page") ?? 1);
    switch (url.pathname) {
      case "/repos/robin/coach/pulls/7":
        return answer({
          head: { sha: head, ref: BRANCH, repo: headRepo && { full_name: headRepo } },
          base: { ref: base, repo: { full_name: "robin/coach" } },
          changed_files: files.length,
          labels: labels.map((name) => ({ name })),
        });
      case "/repos/robin/coach/pulls/7/files":
        return answer(files.slice(0, 3000).slice((page - 1) * perPage, page * perPage));
      case "/repos/robin/coach/issues/7/events":
        return answer(events.slice((page - 1) * perPage, page * perPage));
      // The branch's pushes are in its own repo's activity, which a fork has too.
      case `/repos/${headRepo}/activity`:
        if (activityAnswer !== 200) return answer({ message: "Not Found" }, activityAnswer);
        return answer(url.searchParams.get("ref") === `refs/heads/${BRANCH}` ? pushes.slice(activityReads++ < pushMissing ? 1 : 0).map((push) => ({ ...push, ref: `refs/heads/${BRANCH}` })).slice(0, perPage) : []);
      default:
        return answer({ message: "Not Found" }, 404);
    }
  });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  onTestFinished(() => void http.close());
  return { url: `http://127.0.0.1:${(http.address() as AddressInfo).port}`, changes, unauthorized };
}

/** Runs the gate for an event on commit "b" of the pull request. */
async function gate(event: { action: string } & Record<string, unknown>, state: GitHub) {
  const { url, changes, unauthorized } = await gitHub(state);
  const folder = temporaryFolder("merge-gate");
  const eventPath = join(folder, "event.json");
  const summaryPath = join(folder, "summary.md");
  writeFileSync(eventPath, JSON.stringify({ ...event, pull_request: { number: 7, head: { sha: "b" } } }));
  writeFileSync(summaryPath, "");
  // Plain Node, with only what Actions sets and the token the workflow passes.
  const [command, ...args] = (job.steps.at(-1).run as string).split(" ");
  expect(command).toBe("node");
  const child = spawn(process.execPath, ["--import", join(import.meta.dirname, "no-waiting.ts"), ...args], {
    cwd: REPO,
    env: {
      GITHUB_EVENT_PATH: eventPath,
      GITHUB_STEP_SUMMARY: summaryPath,
      GITHUB_API_URL: url,
      GITHUB_REPOSITORY: "robin/coach",
      GITHUB_TOKEN: "a-token",
    },
  });
  let log = "";
  child.stdout.on("data", (data) => (log += data));
  child.stderr.on("data", (data) => (log += data));
  const [code] = await once(child, "close");
  expect(unauthorized).toEqual([]);
  const waits = [...log.matchAll(/^\[waits (\d+)\]$/gm)].map(([, ms]) => Number(ms));
  return { passes: code === 0, changes, log, waits, summary: readFileSync(summaryPath, "utf8") };
}

const LABEL = "/repos/robin/coach/issues/7/labels/owner-approved";

describe("the Merge Gate", () => {
  it("passes a low-tier pull request, and says so in the run's summary and its log", async () => {
    const { passes, changes, summary, log } = await gate({ action: "opened" }, { files: [doc()] });
    expect(passes, log).toBe(true);
    expect(changes).toEqual([]);
    for (const text of [summary, log]) expect(text).toContain("Risk Tier: low");
  });

  it("holds a high-tier one, whose label releases it", async () => {
    const held = await gate({ action: "opened" }, { files: [doc(), server] });
    expect(held.passes).toBe(false);
    for (const text of [held.summary, held.log]) expect(text).toContain("src/server.ts: not listed as low");

    const { passes, changes, log } = await gate({ action: "labeled", label: { name: "owner-approved" } }, { ...released, files: [doc(), server], labels: ["bug", "owner-approved"] });
    expect(passes, log).toBe(true);
    expect(changes).toEqual([]);
  });

  it("takes the label off when a new commit is pushed, and holds the pull request again", async () => {
    const { passes, changes } = await gate({ action: "synchronize" }, releasedBefore);
    expect(passes).toBe(false);
    expect(changes).toEqual([`DELETE ${LABEL}`]);
  });

  it("doesn't mind that somebody took the label off first", async () => {
    const { passes, log } = await gate({ action: "synchronize" }, { ...releasedBefore, files: [doc()], labelAnswer: 404 });
    expect(passes, log).toBe(true);
  });

  it("fails when the label can't be taken off", async () => {
    expect((await gate({ action: "synchronize" }, { ...releasedBefore, files: [doc()], labelAnswer: 403 })).passes).toBe(false);
  });

  it("keeps a release that came just after another event, when that event's run finds the label on", async () => {
    for (const event of [{ action: "labeled", label: { name: "bug" } }, { action: "edited", changes: { title: { from: "Old" } } }, { action: "reopened" }]) {
      const { passes, changes, log } = await gate(event, { ...released, labels: ["bug", "owner-approved"], events: [labeled(19, "bug"), labeled(20)] });
      expect(passes, log).toBe(true);
      expect(changes).toEqual([]);
    }
  });

  it("keeps a release that came while the push's own run was waiting", async () => {
    // The re-run of an old push's run is the same: it gets the same event again.
    const { passes, changes, log } = await gate({ action: "synchronize", before: "a", after: "b" }, released);
    expect(passes, log).toBe(true);
    expect(changes).toEqual([]);
  });

  it("doesn't keep a release through a new base", async () => {
    const events = [labeled(20), { event: "base_ref_changed", created_at: at(21) }];
    expect(await gate({ action: "edited", changes: { base: { ref: { from: "other" } } } }, { ...released, events })).toMatchObject({ passes: false, changes: [`DELETE ${LABEL}`] });
  });

  it("finds the release among hundreds of events", async () => {
    const events = [labeled(5), ...Array.from({ length: 250 }, () => labeled(6, "bug")), labeled(20)];
    const { passes, log } = await gate({ action: "synchronize" }, { ...released, events });
    expect(passes, log).toBe(true);
  });

  it("waits for GitHub to show the commit's push, and then decides by it", async () => {
    const counts = await gate({ action: "labeled", label: { name: "owner-approved" } }, { ...released, pushMissing: 2 });
    expect(counts, counts.log).toMatchObject({ passes: true, changes: [] });
    expect(counts.waits).toHaveLength(2);
    const ended = await gate({ action: "synchronize" }, { ...releasedBefore, pushMissing: 2 });
    expect(ended).toMatchObject({ passes: false, changes: [`DELETE ${LABEL}`] });
    expect(ended.summary.match(/Risk Tier/g)).toHaveLength(1);
  });

  it("holds a released one, and leaves the label, when GitHub still doesn't show the commit's push after well under a minute", async () => {
    const { passes, changes, summary, waits } = await gate({ action: "synchronize" }, { ...released, pushMissing: Infinity });
    expect(passes).toBe(false);
    expect(changes).toEqual([]);
    expect(summary).toContain("can't tell");
    const waited = waits.reduce((sum, ms) => sum + ms, 0);
    expect(waited).toBeGreaterThanOrEqual(10_000);
    expect(waited).toBeLessThanOrEqual(30_000);
  });

  it("waits for nothing when there's no label, or when reading again can't change the answer", async () => {
    const sameSecond = { ...released, events: [labeled(10)] };
    for (const state of [{ files: [server], pushMissing: Infinity }, { ...released, head: "c" }, released, releasedBefore, sameSecond]) {
      expect((await gate({ action: "synchronize" }, state)).waits).toEqual([]);
    }
  });

  it("reads every page of the files", async () => {
    const files = Array.from({ length: 250 }, (_, i) => doc(i));
    expect((await gate({ action: "opened" }, { files })).passes).toBe(true);
    const { passes, summary } = await gate({ action: "opened" }, { files: [...files, server] });
    expect(passes).toBe(false);
    expect(summary).toContain("src/server.ts");
  });

  it("fails on a commit that isn't the newest, and leaves the label to the newest one's run", async () => {
    const { passes, changes } = await gate({ action: "synchronize" }, { ...releasedBefore, files: [doc()], head: "c" });
    expect(passes).toBe(false);
    expect(changes).toEqual([]);
  });

  it("fails when the pull request goes to another branch by now, which the event of a re-run doesn't say", async () => {
    const event = { action: "labeled", label: { name: "owner-approved" } };
    for (const state of [{ files: [doc()] }, released, releasedBefore]) {
      expect(await gate(event, { ...state, base: "other" })).toMatchObject({ passes: false, changes: [] });
    }
  });

  it("names where a renamed file was", async () => {
    const { summary } = await gate({ action: "opened" }, { files: [{ filename: "docs/b.md", status: "renamed", previous_filename: "src/a.ts" }] });
    expect(summary).toContain("docs/b.md: renamed from src/a.ts");
  });

  it("holds one from a fork, even one that was deleted since", async () => {
    for (const headRepo of ["somebody/coach", null]) {
      const { passes, summary } = await gate({ action: "opened" }, { files: [doc()], headRepo });
      expect(passes).toBe(false);
      expect(summary).toContain("from a fork");
    }
  });

  it("passes one from a fork once it's released, by the pushes to the fork", async () => {
    const fork = { ...released, files: [doc()], headRepo: "somebody/coach" };
    const { passes, log } = await gate({ action: "labeled", label: { name: "owner-approved" } }, fork);
    expect(passes, log).toBe(true);
    expect(await gate({ action: "synchronize" }, { ...fork, events: [labeled(5)] })).toMatchObject({ passes: false, changes: [`DELETE ${LABEL}`] });
  });

  it("says that one from a fork can't be released when GitHub doesn't show the fork's pushes, or the fork is gone", async () => {
    const fork = { ...released, files: [doc()], headRepo: "somebody/coach" };
    for (const state of [{ ...fork, activityAnswer: 403 }, { ...fork, activityAnswer: 404 }, { ...fork, headRepo: null }]) {
      const { passes, changes, summary } = await gate({ action: "labeled", label: { name: "owner-approved" } }, state);
      expect({ passes, changes }).toEqual({ passes: false, changes: [] });
      expect(summary).toContain("can't be released");
    }
  });

  it("fails without a verdict when GitHub doesn't show the repo's own pushes", async () => {
    const { passes, summary, log } = await gate({ action: "opened" }, { ...released, activityAnswer: 403 });
    expect(passes).toBe(false);
    expect(summary).toBe("");
    expect(log).toContain("403");
  });

  it("fails when GitHub doesn't answer as it should", async () => {
    const { passes, log } = await gate({ action: "opened" }, { files: [doc()], broken: true });
    expect(passes).toBe(false);
    expect(log).toContain("502");
  });

  it("doesn't let Actions read a file's name as a command", async () => {
    const { log } = await gate({ action: "opened" }, { files: [{ filename: "src/##[add-mask]a", status: "added" }] });
    const [, token] = /^::stop-commands::(\S+)$/m.exec(log)!;
    expect(token!.length).toBeGreaterThan(20);
    expect(log.indexOf("##[add-mask]")).toBeGreaterThan(log.indexOf("::stop-commands::"));
    expect(log.indexOf(`::${token}::`)).toBeGreaterThan(log.indexOf("##[add-mask]"));
  });
});

describe("the Merge Gate's workflow", () => {
  it("is the one on main, and runs for everything that can change the answer", () => {
    // Actions takes the workflow file from the default branch for this event alone.
    expect(workflow.on).toEqual({
      pull_request_target: { branches: ["main"], types: ["opened", "reopened", "synchronize", "edited", "labeled", "unlabeled"] },
    });
  });

  it("gives its check the name that main's rules require", () => {
    expect(Object.keys(workflow.jobs)).toEqual(["merge-gate"]);
    // A job's `name` would replace its id as the check's name.
    expect(job.name).toBeUndefined();
  });

  it("has no condition, since GitHub counts a skipped check as passed", () => {
    expect(job.if).toBeUndefined();
    for (const step of job.steps) expect(step.if).toBeUndefined();
    for (const part of [job, ...job.steps]) expect(part["continue-on-error"]).toBeUndefined();
  });

  it("has only the permissions it needs", () => {
    expect(workflow.permissions).toEqual({ contents: "read", "pull-requests": "write" });
    expect(job.permissions).toBeUndefined();
  });

  it("runs nothing from the pull request: it checks out main, and installs nothing", () => {
    const actions = job.steps.flatMap(({ uses, with: inputs }: { uses?: string; with?: object }) => (uses ? [[uses.split("@")[0], inputs]] : []));
    expect(actions).toEqual([
      // With no `ref`, this event's checkout is the default branch.
      ["actions/checkout", { "persist-credentials": false }],
      // The gate needs a Node that runs `.ts` files itself.
      ["actions/setup-node", { "node-version": 24 }],
    ]);
    const commands = job.steps.filter(({ run }: { run?: string }) => run);
    expect(commands).toEqual([{ run: "node merge-gate/main.ts", env: { GITHUB_TOKEN: "${{ github.token }}" } }]);
  });

  it("runs one at a time for a pull request, and drops none", () => {
    expect(workflow.concurrency).toEqual({ group: "merge-gate-${{ github.event.pull_request.number }}", queue: "max" });
  });
});
