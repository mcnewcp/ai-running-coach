// The Merge Gate's check, as its workflow runs it: asks GitHub what the pull
// request is now, and passes or fails (see gate.ts). It runs in GitHub Actions
// only, with plain Node and nothing installed.
import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { decide, MOST_FILES_LISTED, type PullRequest } from "./gate.ts";
import { type History, RELEASE_LABEL } from "./release.ts";
import type { ChangedFile } from "./risk-tier.ts";

type Payload = { pull_request: { number: number; head: { sha: string } } };
type PullRequestAnswer = {
  // There's no `repo` when a fork was deleted.
  head: { sha: string; ref: string; repo: { full_name: string } | null };
  base: { ref: string; repo: { full_name: string } };
  changed_files: number;
  labels: { name: string }[];
};
type FileAnswer = { filename: string; status: ChangedFile["status"]; previous_filename?: string };
type EventAnswer = { event: string; created_at: string; label?: { name: string } };
type ActivityAnswer = { timestamp: string; before: string; after: string };

const PER_PAGE = 100;

// GitHub can show a push a few seconds late.
const MOST_READS = 5;
const BETWEEN_READS = 5_000;

// Nothing else of the event is used: it can be older than what the pull request
// is now, and a re-run replays it.
const { number, head: checked } = (JSON.parse(readFileSync(env("GITHUB_EVENT_PATH"), "utf8")) as Payload).pull_request;

let decision = decide(checked.sha, await pullRequestNow());
for (let read = 1; decision.readAgain && read < MOST_READS; read++) {
  await setTimeout(BETWEEN_READS);
  decision = decide(checked.sha, await pullRequestNow());
}
const { passes, takeLabelOff, summary } = decision;

appendFileSync(env("GITHUB_STEP_SUMMARY"), summary);
// In the log too, which `gh run view --log` shows. Actions takes commands from
// the log, and a file's name could be one.
const resume = randomUUID();
console.log(`::stop-commands::${resume}\n${summary}\n::${resume}::`);

if (takeLabelOff) {
  const response = await call("DELETE", `issues/${number}/labels/${RELEASE_LABEL}`);
  // Somebody else may have taken it off by now.
  if (!response.ok && response.status !== 404) throw await refusal(response);
}
process.exitCode = passes ? 0 : 1;

/** In this order, so that what changes meanwhile shows: a push while the files are read gives the pull request another commit, and a later one gives the branch a push that isn't the commit's. */
async function pullRequestNow(): Promise<PullRequest> {
  const files = await changedFiles();
  const { head, base, changed_files: fileCount, labels } = await get<PullRequestAnswer>(`pulls/${number}`);
  const events = await recordedEvents();
  const activity = head.repo ? await activityOf(head.repo.full_name, head.ref) : [];
  return {
    headSha: head.sha,
    base: base.ref,
    fromFork: head.repo?.full_name !== base.repo.full_name,
    files,
    fileCount,
    labels: labels.map(({ name }) => name),
    events,
    activity,
  };
}

async function changedFiles(): Promise<ChangedFile[]> {
  const files = await everyPage<FileAnswer>(`pulls/${number}/files`, MOST_FILES_LISTED);
  return files.map(({ filename, status, previous_filename }) => ({ path: filename, status, previousPath: previous_filename }));
}

async function recordedEvents(): Promise<History["events"]> {
  const events = await everyPage<EventAnswer>(`issues/${number}/events`);
  return events.map(({ event, created_at, label }) => ({ event, at: Date.parse(created_at), label: label?.name }));
}

/** What last happened to the branch, from the repo it's in. Nothing if GitHub doesn't show a fork's. */
async function activityOf(repo: string, branch: string): Promise<History["activity"]> {
  const response = await call("GET", `activity?ref=${encodeURIComponent(`refs/heads/${branch}`)}&per_page=${PER_PAGE}`, repo);
  if (repo !== env("GITHUB_REPOSITORY") && [403, 404].includes(response.status)) return [];
  if (!response.ok) throw await refusal(response);
  return ((await response.json()) as ActivityAnswer[]).map(({ timestamp, before, after }) => ({ at: Date.parse(timestamp), before, after }));
}

async function everyPage<Item>(path: string, most = Infinity): Promise<Item[]> {
  const items: Item[] = [];
  for (let page = 1; ; page++) {
    const answer = await get<Item[]>(`${path}?per_page=${PER_PAGE}&page=${page}`);
    items.push(...answer);
    if (answer.length < PER_PAGE || items.length >= most) return items;
  }
}

async function get<Answer>(path: string): Promise<Answer> {
  const response = await call("GET", path);
  if (!response.ok) throw await refusal(response);
  return (await response.json()) as Answer;
}

function call(method: string, path: string, repo = env("GITHUB_REPOSITORY")): Promise<Response> {
  return fetch(`${env("GITHUB_API_URL")}/repos/${repo}/${path}`, {
    method,
    headers: { accept: "application/vnd.github+json", authorization: `Bearer ${env("GITHUB_TOKEN")}`, "x-github-api-version": "2022-11-28" },
  });
}

async function refusal(response: Response): Promise<Error> {
  return new Error(`GitHub answered ${response.status} for ${response.url}: ${await response.text()}`);
}

function env(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} isn't set: this runs in GitHub Actions, as .github/workflows/merge-gate.yml does`);
  return value;
}
