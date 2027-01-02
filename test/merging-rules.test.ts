// Agents have the owner's own access to GitHub, so what keeps them from merging
// what the owner wanted to see is what their docs and skills say. These tests
// notice when a skill loses the way to those rules, or gets a command that
// breaks them.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(import.meta.dirname, "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");
const markdownIn = (folder: string) => readdirSync(join(root, folder), { recursive: true, encoding: "utf8" }).filter((path) => path.endsWith(".md")).map((path) => join(folder, path));

const RULES = "docs/agents/merging.md";
const skills = markdownIn(".claude/skills").filter((path) => path.endsWith("SKILL.md"));
const everything = [...skills, ...markdownIn("docs/agents")];
const thatSay = (words: RegExp, paths = everything) => paths.filter((path) => words.test(read(path)));

describe("the agents' docs and skills", () => {
  it("send whoever opens, readies or merges a pull request to the rules for merging", () => {
    const merging = thatSay(/gh pr (create|ready|merge)/, skills);
    expect(merging).toContain(".claude/skills/org-implement-spec/SKILL.md");
    expect(merging).toContain(".claude/skills/org-squash-merge/SKILL.md");
    for (const path of [...merging, ".claude/skills/org-pr/SKILL.md"]) expect(read(path), path).toContain(RULES);
  });

  it("never have a command that releases a pull request or goes round the Merge Gate", () => {
    expect(thatSay(/label[ =]["']?owner-approved/)).toEqual([]);
    expect(thatSay(/gh pr merge[^`\n]* --admin/)).toEqual([]);
  });

  it("turn on auto-merge in one place, where it says that it's for the low tier", () => {
    expect(thatSay(/--auto\b/)).toEqual([RULES]);
    expect(read(RULES)).toMatch(/^.*\blow\b.*gh pr merge <n> --auto --squash/im);
  });
});

describe("the org-implement-spec skill", () => {
  const skill = read(".claude/skills/org-implement-spec/SKILL.md");

  it("finds the tier with a command there is, and has a review for each that the tier calls for", () => {
    const { scripts } = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    expect(skill).toContain("npm run risk-tier");
    expect(scripts).toHaveProperty("risk-tier");
    for (const review of ["org-spec-review", "code-review", "security-review"]) expect(skill).toContain(`\`${review}\``);
  });
});
