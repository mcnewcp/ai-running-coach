// A made-up git repo, with nothing in it of the git configuration of whoever
// runs the tests.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const GIT_ENV = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "A",
  GIT_AUTHOR_EMAIL: "a@example.com",
  GIT_COMMITTER_NAME: "A",
  GIT_COMMITTER_EMAIL: "a@example.com",
};

export type Repo = {
  folder: string;
  git(...args: string[]): string;
  /** Writes a file, making its folder if need be. */
  write(path: string, content: string): void;
  /** Commits all there is, and returns the commit. */
  commit(): string;
};

/** Makes `folder` a git repo whose first branch is `main`. */
export function repoIn(folder: string): Repo {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: folder, encoding: "utf8", env: { PATH: process.env.PATH, ...GIT_ENV }, stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "--quiet", "--initial-branch=main");
  return {
    folder,
    git,
    write(path, content) {
      mkdirSync(dirname(join(folder, path)), { recursive: true });
      writeFileSync(join(folder, path), content);
    },
    commit() {
      git("add", "--all");
      git("commit", "--quiet", "--allow-empty", "--message=A commit");
      return git("rev-parse", "HEAD");
    },
  };
}
