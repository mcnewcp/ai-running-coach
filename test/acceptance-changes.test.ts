// The Acceptance Report's opening: which scenario files the branch changed. The
// repos are made up, and so are the files in them.
import { beforeEach, describe, expect, it } from "vitest";
import { scenarioChanges } from "../acceptance/changes";
import { report } from "../acceptance/report";
import { type Repo, repoIn } from "./git";
import { temporaryFolder } from "./temporary-folder";

const MORNING = "acceptance/scenarios/morning.yaml";
const EVENING = "acceptance/scenarios/evening.yaml";
const RACE_BUILD = "acceptance/starting-points/race-build.yaml";

let repo: Repo;
let base: string;

/** A repo on a branch that has nothing of its own yet. */
beforeEach(() => {
  repo = repoIn(temporaryFolder("repo"));
  repo.write(MORNING, "name: Morning\nsleep: 7\n");
  repo.write(RACE_BUILD, "about: A race build\n");
  repo.write("README.md", "Read me\n");
  base = repo.commit();
  repo.git("checkout", "--quiet", "-b", "work");
});

const opening = () => report([], { commit: null, changes: scenarioChanges(repo.folder) });

describe("the Acceptance Report's opening", () => {
  it("says so when no scenario changed", () => {
    repo.write("README.md", "Read me again\n");
    repo.commit();
    expect(opening()).toMatch(
      new RegExp(`^# Acceptance Report\n\n## Scenarios changed on this branch\n\nNone: every scenario and starting point is as it was where the branch left \`main\` \\(\`${base.slice(0, 7)}\`\\)\\.\n\n## Every Acceptance Run\n`),
    );
  });

  it("has each scenario that was changed, added or removed, with its diff, before the table", () => {
    repo.write(MORNING, "name: Morning\nsleep: 6\n");
    repo.write(EVENING, "name: Evening\n");
    repo.git("rm", "--quiet", RACE_BUILD);
    repo.commit();
    const text = opening();
    const inOrder = [
      "# Acceptance Report\n\n## Scenarios changed on this branch",
      `### Added: \`${EVENING}\`\n\n\`\`\`diff\n`,
      "+name: Evening",
      `### Changed: \`${MORNING}\`\n\n\`\`\`diff\n`,
      " name: Morning\n-sleep: 7\n+sleep: 6",
      `### Removed: \`${RACE_BUILD}\`\n\n\`\`\`diff\n`,
      "-about: A race build",
      "| Scenario | Verdict |",
    ];
    const at = inOrder.map((part) => text.indexOf(part));
    expect(at, text).not.toContain(-1);
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(text).not.toContain("None");
    expect(text).not.toContain(repo.folder);
  });

  it("has changes that aren't committed, or that git ignores", () => {
    repo.write(MORNING, "name: Morning\nsleep: 6\n");
    repo.write(EVENING, "name: Evening\n");
    repo.write("acceptance/scenarios/local.yaml", "name: Local\n");
    repo.write(".gitignore", "local.yaml\n");
    const text = opening();
    expect(text).toContain("-sleep: 7\n+sleep: 6");
    expect(text).toContain(`### Added: \`${EVENING}\``);
    expect(text).toContain("+name: Evening");
    expect(text).toContain("+name: Local");
    expect(text).not.toContain(repo.folder);
  });

  it("leaves out what only the main branch changed since", () => {
    repo.git("checkout", "--quiet", "main");
    repo.write(MORNING, "name: Morning\nsleep: 9\n");
    repo.commit();
    repo.git("checkout", "--quiet", "work");
    expect(opening()).toContain("None:");
  });

  it("goes by the remote's main branch, not a local one that has the work already", () => {
    repo.git("update-ref", "refs/remotes/origin/main", base);
    repo.write(MORNING, "name: Morning\nsleep: 6\n");
    repo.commit();
    repo.git("branch", "--force", "main", "HEAD");
    expect(opening()).toContain("-sleep: 7\n+sleep: 6");
  });

  it("isn't changed by how git is configured to show a diff", () => {
    repo.git("config", "color.ui", "always");
    repo.git("config", "diff.noprefix", "true");
    repo.git("config", "diff.external", "echo");
    repo.write(MORNING, "name: Morning\nsleep: 6\n");
    repo.write(EVENING, "name: Evening\n");
    const text = opening();
    expect(text).toContain(`--- a/${MORNING}\n+++ b/${MORNING}\n`);
    expect(text).toContain(`+++ b/${EVENING}\n@@ -0,0 +1 @@\n+name: Evening`);
  });

  it("has the diff even if the branch says that such files have none to show", () => {
    repo.write(".gitattributes", "*.yaml -diff\n");
    repo.write(MORNING, "name: Morning\nsleep: 6\n");
    repo.commit();
    repo.write(EVENING, "name: Evening\n");
    const text = opening();
    expect(text).toContain("-sleep: 7\n+sleep: 6");
    expect(text).toContain("+name: Evening");
    expect(text).not.toContain("Binary files");
  });

  it.each([
    ["there's no main branch", () => repo.git("branch", "--delete", "--force", "main"), "has no `main` branch"],
    [
      "the main branch has no history in common",
      () => {
        repo.git("checkout", "--quiet", "--orphan", "another");
        repo.write("README.md", "Another project\n");
        repo.commit();
      },
      "has no commit in common with `main`",
    ],
  ])("doesn't claim that nothing changed when %s", (_, when, why) => {
    when();
    expect(opening()).toContain("**It can't be told whether scenarios changed.**");
    expect(opening()).toContain(why);
    expect(opening()).not.toContain("None:");
  });

  it("doesn't claim that nothing changed outside a git repo", () => {
    const text = report([], { commit: null, changes: scenarioChanges(temporaryFolder("no-repo")) });
    expect(text).toContain("**It can't be told whether scenarios changed.**");
  });
});
