// `npm run risk-tier` tells an agent a branch's Risk Tier before there's a pull
// request for the Merge Gate to check. It's played here on made-up repos.
import { spawnSync } from "node:child_process";
import { readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { GIT_ENV, type Repo, repoIn } from "./git";
import { temporaryFolder } from "./temporary-folder";

const root = join(import.meta.dirname, "..");
const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { scripts: Record<string, string> };
const TIERS_FILE = "merge-gate/risk-tiers.json";

/** What `npm run risk-tier` does in this repo. */
function riskTierOf({ folder }: Repo) {
  const [program, script, ...args] = scripts["risk-tier"]!.split(" ");
  expect(program).toBe("node");
  const { status, stdout, stderr } = spawnSync(process.execPath, [join(root, script!), ...args], { cwd: folder, encoding: "utf8", env: { PATH: process.env.PATH, ...GIT_ENV } });
  return { status, stdout, stderr };
}

/** A repo on a branch that has just left `origin/main`, where these files are. */
function branchFrom(onMain: Record<string, string>): Repo {
  const repo = repoIn(temporaryFolder("branch-tier"));
  for (const [path, content] of Object.entries(onMain)) repo.write(path, content);
  repo.git("update-ref", "refs/remotes/origin/main", repo.commit());
  repo.git("switch", "--quiet", "--create=work");
  return repo;
}

const tiers = (...patterns: string[]) => JSON.stringify({ low: { Notes: patterns } });

it("gives the tier of what the branch's commits change, and the files that set it", () => {
  const repo = branchFrom({ [TIERS_FILE]: tiers("notes/**"), "notes/old.md": "Old\n", "notes/kept.md": "Kept\n" });
  repo.write("notes/new.md", "New\n");
  repo.write("notes/kept.md", "Changed\n");
  repo.commit();
  expect(riskTierOf(repo)).toEqual({
    status: 0,
    stdout: "Risk Tier: low\n- notes/kept.md: Notes\n- notes/new.md: Notes\n",
    stderr: "",
  });

  repo.git("rm", "--quiet", "notes/old.md");
  repo.commit();
  expect(riskTierOf(repo).stdout).toBe("Risk Tier: high\n- notes/old.md: deleted\n");
});

it("knows a renamed file, whatever git's configuration is", () => {
  const repo = branchFrom({ [TIERS_FILE]: tiers("notes/**"), "notes/old.md": "The same words\n" });
  repo.git("config", "diff.renames", "false");
  repo.git("mv", "notes/old.md", "notes/new.md");
  repo.commit();
  expect(riskTierOf(repo).stdout).toBe("Risk Tier: high\n- notes/new.md: renamed from notes/old.md\n");
});

it("doesn't call a file that became another kind of file modified", () => {
  const repo = branchFrom({ [TIERS_FILE]: tiers("notes/**"), "notes/a.md": "A\n", "notes/b.md": "B\n" });
  repo.git("rm", "--quiet", "notes/b.md");
  symlinkSync("a.md", join(repo.folder, "notes/b.md"));
  repo.commit();
  expect(riskTierOf(repo).stdout).toBe("Risk Tier: high\n- notes/b.md: neither added nor modified, but changed\n");
});

it("keeps a file to one line, whatever its name is", () => {
  const repo = branchFrom({ [TIERS_FILE]: tiers("notes/**") });
  repo.write("notes/a\nRisk Tier: low.md", "A\n");
  repo.commit();
  expect(riskTierOf(repo).stdout).toBe("Risk Tier: low\n- notes/a\\u{a}Risk Tier: low.md: Notes\n");
});

it("goes by the tiers file on `main`, which the branch can't change", () => {
  const repo = branchFrom({ [TIERS_FILE]: tiers("notes/**"), "src/server.ts": "1\n" });
  repo.write(TIERS_FILE, tiers("**"));
  repo.write("src/server.ts", "2\n");
  repo.commit();
  expect(riskTierOf(repo).stdout).toBe(`Risk Tier: high\n- ${TIERS_FILE}: defines the Risk Tiers\n- src/server.ts: not listed as low\n`);
});

it("goes by the branch's own tiers file while `main` has none", () => {
  const repo = branchFrom({ "README.md": "Old\n" });
  repo.write("README.md", "New\n");
  repo.commit();
  expect(riskTierOf(repo).stdout).toBe("Risk Tier: low\n- README.md: Docs\n");
});

it("gives no tier when there's no `origin/main` to compare with", () => {
  const repo = repoIn(temporaryFolder("branch-tier"));
  repo.commit();
  const { status, stdout, stderr } = riskTierOf(repo);
  expect(status).toBe(1);
  expect(stdout).toBe("");
  expect(stderr).toContain("origin/main");
});
