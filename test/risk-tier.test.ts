// Which pull requests merge without the owner goes by the files they change.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type ChangedFile, riskTier } from "../merge-gate/risk-tier.ts";

const added = (path: string): ChangedFile => ({ path, status: "added" });
const removed = (path: string): ChangedFile => ({ path, status: "removed" });
const renamed = (previousPath: string, path: string): ChangedFile => ({ path, status: "renamed", previousPath });
const modified = (path: string): ChangedFile => ({ path, status: "modified" });

/** The tier of a pull request that changes only this file. */
const tierOf = (file: ChangedFile) => riskTier([file]).tier;

describe("the low tier", () => {
  it.each([
    ["the README", "README.md"],
    ["a doc", "docs/home-server.md"],
    ["a decision record", "docs/adr/0001-athlete-record-lives-outside-the-repo.md"],
    ["the glossary", "GLOSSARY.md"],
    ["a test", "test/runs.test.ts"],
    ["a test's fixture", "test/fixtures/archive/data/runs.csv"],
    ["a workflow skill", ".claude/skills/org-tdd/SKILL.md"],
  ])("has %s, added or changed", (_, path) => {
    expect(tierOf(added(path))).toBe("low");
    expect(tierOf(modified(path))).toBe("low");
  });
});

describe("an Acceptance Scenario or a starting point", () => {
  it.each([
    ["Acceptance Scenario", "acceptance/scenarios/over-the-mileage-cap.yaml"],
    ["starting point", "acceptance/starting-points/off-season.yaml"],
  ])("is low when it's a %s that's added, and high when it's one that's changed", (_, path) => {
    expect(tierOf(added(path))).toBe("low");
    expect(tierOf(modified(path))).toBe("high");
  });
});

describe("the high tier", () => {
  it.each([
    ["the server", "src/server.ts"],
    ["the service", "service/cli.ts"],
    ["the backup", "service/backup.ts"],
    ["a migration", "migrations/0001_programs_phases.sql"],
    ["its resources", "resources/nutrition-guidance.md"],
    ["the acceptance code", "acceptance/run.ts"],
    ["the acceptance code's expectations", "acceptance/expectations/record.ts"],
    ["the dependencies", "package.json"],
    ["the dependencies' lock file", "package-lock.json"],
    ["CI", ".github/workflows/ci.yml"],
    ["the agents' settings", ".claude/settings.json"],
    ["the Merge Gate", "merge-gate/risk-tier.ts"],
    ["the tests' configuration", "vitest.config.ts"],
    ["a path nobody listed", "somewhere/new.md"],
    ["a file in docs/ that isn't a doc", "docs/build.ts"],
    ["agent settings in a low folder", "test/.claude/settings.json"],
  ])("has %s, added or changed", (_, path) => {
    const high = { tier: "high", setBy: [{ path, because: "not listed as low" }] };
    expect(riskTier([added(path)])).toEqual(high);
    expect(riskTier([modified(path)])).toEqual(high);
  });
});

describe("whatever folder it's in", () => {
  // Nothing in the tiers file can lower these: here it lists every path there is.
  const everything = { Everything: ["**"] };
  const high = (file: ChangedFile, because: string) => {
    const setBy = [{ path: file.path, because }];
    expect(riskTier([file])).toEqual({ tier: "high", setBy });
    expect(riskTier([file], everything)).toEqual({ tier: "high", setBy });
  };

  it("a deleted file is high", () => {
    for (const path of ["test/runs.test.ts", "docs/home-server.md", "acceptance/scenarios/over-the-mileage-cap.yaml"]) high(removed(path), "deleted");
  });

  it("a renamed file is high, and is said to be renamed from its old path", () => {
    high(renamed("test/runs.test.ts", "test/run.test.ts"), "renamed from test/runs.test.ts");
    high(renamed("src/server.ts", "docs/server.md"), "renamed from src/server.ts");
  });

  it("a file GitHub says was anything but added or modified is high", () => {
    high({ path: "test/runs.test.ts", status: "changed" }, "neither added nor modified, but changed");
  });

  it("the tiers file is high", () => {
    for (const change of [added, modified]) high(change("merge-gate/risk-tiers.json"), "defines the Risk Tiers");
  });

  it("a CLAUDE.md is high: the Coaching Framework, and any other that Claude Code would follow", () => {
    for (const path of ["CLAUDE.md", "docs/CLAUDE.md", "test/CLAUDE.md", ".claude/skills/org-tdd/CLAUDE.md"]) {
      for (const change of [added, modified]) high(change(path), "instructions that Claude Code follows");
    }
  });

  it("a changed Acceptance Scenario or starting point is high", () => {
    for (const path of ["acceptance/scenarios/over-the-mileage-cap.yaml", "acceptance/starting-points/off-season.yaml"]) {
      high(modified(path), "only a new Acceptance Scenario or starting point is low");
    }
  });
});

describe("a pull request with several files", () => {
  it("takes the tier of its riskiest file, and names only the files that set it", () => {
    const files = [modified("docs/home-server.md"), modified("src/server.ts"), added("test/new.test.ts"), removed("test/runs.test.ts")];
    expect(riskTier(files)).toEqual({
      tier: "high",
      setBy: [
        { path: "src/server.ts", because: "not listed as low" },
        { path: "test/runs.test.ts", because: "deleted" },
      ],
    });
  });

  it("is low when every file is, and says what each one is", () => {
    expect(riskTier([modified("docs/home-server.md"), modified("GLOSSARY.md"), added("acceptance/scenarios/new.yaml")])).toEqual({
      tier: "low",
      setBy: [
        { path: "docs/home-server.md", because: "Docs" },
        { path: "GLOSSARY.md", because: "The glossary" },
        { path: "acceptance/scenarios/new.yaml", because: "New Acceptance Scenarios and starting points" },
      ],
    });
  });

  it("is high when no files are given, since none of them was found to be low", () => {
    expect(riskTier([])).toEqual({ tier: "high", setBy: [] });
  });
});

describe("the top level of the repo", () => {
  // A new folder or file there fails this test until somebody decides its tier:
  // list it in merge-gate/risk-tiers.json if it's low, or here if it's high.
  const MEANT_TO_BE_HIGH = [
    ".github",
    ".gitignore",
    "CLAUDE.md",
    "merge-gate",
    "migrations",
    "package-lock.json",
    "package.json",
    "resources",
    "scripts",
    "service",
    "src",
    "tsconfig.json",
    "vitest.config.ts",
  ];

  it("has nothing whose tier nobody decided", () => {
    const paths = execFileSync("git", ["ls-files", "-z"], { cwd: join(import.meta.dirname, ".."), encoding: "utf8" }).split("\0").filter(Boolean);
    const topLevel = (path: string) => path.split("/")[0]!;
    const withSomethingLow = new Set(paths.filter((path) => tierOf(added(path)) === "low").map(topLevel));
    const withNothingLow = [...new Set(paths.map(topLevel))].filter((name) => !withSomethingLow.has(name));
    expect(withNothingLow.sort()).toEqual([...MEANT_TO_BE_HIGH].sort());
  });
});
