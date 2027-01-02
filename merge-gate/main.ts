// The merge gate's check, as its workflow runs it: asks GitHub what the pull
// request is now, and passes or fails (see gate.ts). It runs in GitHub Actions
// only, with plain Node and nothing installed.
import { randomUUID } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { decide, MOST_FILES_LISTED, RELEASE_LABEL } from "./gate.ts";
import type { ChangedFile } from "./risk-tier.ts";

type Payload = {
  action: string;
  label?: { name: string };
  changes?: { base?: unknown };
  pull_request: { number: number; head: { sha: string } };
};
type PullRequestAnswer = {
  // There's no `repo` when a fork was deleted.
  head: { sha: string; repo: { full_name: string } | null };
  base: { repo: { full_name: string } };
  changed_files: number;
  labels: { name: string }[];
};
type FileAnswer = { filename: string; status: ChangedFile["status"]; previous_filename?: string };
type CheckRunsAnswer = { check_runs: { conclusion: string | null }[] };

const FILES_A_PAGE = 100;

const payload = JSON.parse(readFileSync(env("GITHUB_EVENT_PATH"), "utf8")) as Payload;
const { number, head } = payload.pull_request;

const files = await changedFiles();
const { check_runs: earlier } = await get<CheckRunsAnswer>(`commits/${head.sha}/check-runs?check_name=${env("GITHUB_JOB")}&status=completed&filter=all&per_page=100`);
// Last, so that a push while the files were being read shows.
const pullRequest = await get<PullRequestAnswer>(`pulls/${number}`);

const { passes, takeLabelOff, summary } = decide(
  { action: payload.action, label: payload.label?.name, baseChanged: payload.changes?.base !== undefined, headSha: head.sha },
  {
    headSha: pullRequest.head.sha,
    fromFork: pullRequest.head.repo?.full_name !== pullRequest.base.repo.full_name,
    files,
    fileCount: pullRequest.changed_files,
    labels: pullRequest.labels.map(({ name }) => name),
    passedBefore: earlier.some(({ conclusion }) => conclusion === "success"),
  },
);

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

async function changedFiles(): Promise<ChangedFile[]> {
  const files: ChangedFile[] = [];
  for (let page = 1; ; page++) {
    const answer = await get<FileAnswer[]>(`pulls/${number}/files?per_page=${FILES_A_PAGE}&page=${page}`);
    files.push(...answer.map(({ filename, status, previous_filename }) => ({ path: filename, status, previousPath: previous_filename })));
    if (answer.length < FILES_A_PAGE || files.length >= MOST_FILES_LISTED) return files;
  }
}

async function get<Answer>(path: string): Promise<Answer> {
  const response = await call("GET", path);
  if (!response.ok) throw await refusal(response);
  return (await response.json()) as Answer;
}

function call(method: string, path: string): Promise<Response> {
  return fetch(`${env("GITHUB_API_URL")}/repos/${env("GITHUB_REPOSITORY")}/${path}`, {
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
