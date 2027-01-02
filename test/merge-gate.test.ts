// What the merge gate decides about a pull request, from the event that ran it
// and what the pull request is now.
import { describe, expect, it } from "vitest";
import { decide, type Event, type PullRequest } from "../merge-gate/gate.ts";
import type { ChangedFile } from "../merge-gate/risk-tier.ts";

const DOC: ChangedFile = { path: "docs/home-server.md", status: "modified" };
const SERVER: ChangedFile = { path: "src/server.ts", status: "modified" };

const opened: Event = { action: "opened", headSha: "b" };
const pushed: Event = { action: "synchronize", headSha: "b" };
const released: Event = { action: "labeled", label: "owner-approved", headSha: "b" };
const otherLabel: Event = { action: "labeled", label: "bug", headSha: "b" };
const unlabeled: Event = { action: "unlabeled", label: "owner-approved", headSha: "b" };
const retitled: Event = { action: "edited", headSha: "b" };
const newBase: Event = { action: "edited", baseChanged: true, headSha: "b" };
const reopened: Event = { action: "reopened", headSha: "b" };

const pullRequest = (files: ChangedFile[], rest: Partial<PullRequest> = {}): PullRequest => ({
  headSha: "b",
  fromFork: false,
  files,
  fileCount: files.length,
  labels: [],
  passedBefore: false,
  ...rest,
});
const labelled = { labels: ["owner-approved"] };

describe("a low-tier pull request", () => {
  it.each([opened, pushed, otherLabel, unlabeled, retitled, newBase, reopened])("passes without the owner ($action)", (event) => {
    expect(decide(event, pullRequest([DOC]))).toMatchObject({ passes: true, takeLabelOff: false });
  });

  it("has a summary with the tier and the files that set it", () => {
    const { summary } = decide(opened, pullRequest([DOC]));
    expect(summary).toContain("Risk Tier: low");
    expect(summary).toContain("docs/home-server.md: Docs");
  });
});

describe("a high-tier pull request", () => {
  it("fails until it carries the label", () => {
    for (const event of [opened, pushed, otherLabel, unlabeled, retitled, newBase, reopened]) {
      expect(decide(event, pullRequest([DOC, SERVER]))).toMatchObject({ passes: false, takeLabelOff: false });
    }
    expect(decide(released, pullRequest([DOC, SERVER], labelled))).toMatchObject({ passes: true, takeLabelOff: false });
  });

  it("isn't released by another label, or by one that is off again", () => {
    expect(decide(otherLabel, pullRequest([SERVER], { labels: ["bug"] })).passes).toBe(false);
    expect(decide(released, pullRequest([SERVER])).passes).toBe(false);
  });

  it("has a summary with the tier, only the files that set it, and how it's released", () => {
    const held = decide(opened, pullRequest([DOC, SERVER])).summary;
    expect(held).toContain("Risk Tier: high");
    expect(held).toContain("src/server.ts: not listed as low");
    expect(held).not.toContain("docs/home-server.md");
    expect(held).toContain("Held");
    expect(held).toContain("`owner-approved`");

    const { summary } = decide(released, pullRequest([DOC, SERVER], labelled));
    expect(summary).toContain("Risk Tier: high");
    expect(summary).toContain("src/server.ts: not listed as low");
    expect(summary).toContain("Released");
    expect(summary).not.toContain("Held");
  });
});

describe("the label", () => {
  const passed = { ...labelled, passedBefore: true };

  it("is taken off by a push, and the pull request is held again", () => {
    const { summary, ...decision } = decide(pushed, pullRequest([SERVER], labelled));
    expect(decision).toEqual({ passes: false, takeLabelOff: true });
    expect(summary).toContain("Held");
    expect(summary).toContain("new commit");
  });

  it("is taken off by a push that goes back to a commit that passed", () => {
    expect(decide(pushed, pullRequest([SERVER], passed))).toMatchObject({ passes: false, takeLabelOff: true });
  });

  it("is taken off by a push to a low-tier pull request, which passes all the same", () => {
    expect(decide(pushed, pullRequest([DOC], labelled))).toMatchObject({ passes: true, takeLabelOff: true });
  });

  it("is taken off when the base branch changes, since that changes what would be merged", () => {
    expect(decide(newBase, pullRequest([SERVER], passed))).toMatchObject({ passes: false, takeLabelOff: true });
  });

  it("stays through anything else that happens to a commit it released", () => {
    for (const event of [otherLabel, retitled, reopened]) {
      expect(decide(event, pullRequest([SERVER], passed))).toMatchObject({ passes: true, takeLabelOff: false });
    }
  });

  it("is taken off when it was put on an earlier commit, whose push the gate missed", () => {
    for (const event of [otherLabel, retitled, reopened]) {
      expect(decide(event, pullRequest([SERVER], labelled))).toMatchObject({ passes: false, takeLabelOff: true });
    }
  });

  it("counts when the pull request is opened with it", () => {
    expect(decide(opened, pullRequest([SERVER], labelled))).toMatchObject({ passes: true, takeLabelOff: false });
  });
});

describe("a pull request that changed while the gate ran", () => {
  it("fails on the old commit, and leaves the label to the new commit's own run", () => {
    for (const [event, files] of [[opened, [DOC]], [released, [SERVER]], [pushed, [SERVER]]] as const) {
      const { summary, ...decision } = decide(event, pullRequest([...files], { ...labelled, headSha: "c" }));
      expect(decision).toEqual({ passes: false, takeLabelOff: false });
      expect(summary).toContain("newer commit");
    }
  });
});

describe("a pull request from a fork", () => {
  it("is high whatever it changes, and passes once released", () => {
    const { passes, summary } = decide(opened, pullRequest([DOC], { fromFork: true }));
    expect(passes).toBe(false);
    expect(summary).toContain("Risk Tier: high");
    expect(summary).toContain("from a fork");
    expect(decide(released, pullRequest([DOC], { fromFork: true, ...labelled })).passes).toBe(true);
  });
});

describe("a pull request whose files GitHub doesn't all list", () => {
  it("is high when the list is shorter or longer than the pull request's own count", () => {
    for (const fileCount of [0, 2]) {
      const { passes, summary } = decide(opened, pullRequest([DOC], { fileCount }));
      expect(passes).toBe(false);
      expect(summary).toContain("Risk Tier: high");
      expect(summary).toContain("every file");
    }
  });

  it("is high at the 3000 files where GitHub's list stops", () => {
    const files = (length: number) => Array.from({ length }, (_, i): ChangedFile => ({ path: `docs/${i}.md`, status: "added" }));
    expect(decide(opened, pullRequest(files(2999))).passes).toBe(true);
    expect(decide(opened, pullRequest(files(3000))).passes).toBe(false);
  });

  it("is high when it lists none", () => {
    const { passes, summary } = decide(opened, pullRequest([]));
    expect(passes).toBe(false);
    expect(summary).toContain("no changed files");
  });
});

it("can't be made to write its own lines in the summary by a file's name", () => {
  const { summary } = decide(opened, pullRequest([{ path: "docs/a\n```\n# Released\u202e.md", status: "added" }]));
  expect(summary).toContain("docs/a\\u{a}```\\u{a}# Released\\u{202e}.md");
});
