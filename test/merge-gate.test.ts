// What the Merge Gate decides about a commit, from what the pull request is now
// and when GitHub says that things happened to it.
import { describe, expect, it } from "vitest";
import { decide, type PullRequest } from "../merge-gate/gate.ts";
import type { ChangedFile } from "../merge-gate/risk-tier.ts";

const DOC: ChangedFile = { path: "docs/home-server.md", status: "modified" };
const SERVER: ChangedFile = { path: "src/server.ts", status: "modified" };

/** A pull request whose newest commit, "b", was pushed at 10. */
const pullRequest = (files: ChangedFile[], rest: Partial<PullRequest> = {}): PullRequest => ({
  headSha: "b",
  base: "main",
  fromFork: false,
  files,
  fileCount: files.length,
  labels: [],
  events: [],
  activity: [push(10, "a", "b"), push(1, NONE, "a")],
  ...rest,
});

/** What GitHub gives for the commit before a branch was there, and after it's gone. */
const NONE = "0".repeat(40);
const push = (at: number, before: string, after: string) => ({ at, before, after });
const putOn = (at: number, label = "owner-approved") => ({ at, event: "labeled", label });
const takenOff = (at: number) => ({ at, event: "unlabeled", label: "owner-approved" });
const happened = (at: number, event: string) => ({ at, event });

/** With the label on it, and these events. */
const labelled = (...events: PullRequest["events"]) => ({ labels: ["owner-approved"], events });
const released = labelled(putOn(20));

describe("a low-tier pull request", () => {
  it("passes without the owner", () => {
    expect(decide("b", pullRequest([DOC]))).toMatchObject({ passes: true, takeLabelOff: false });
  });

  it("has a summary with the tier and the files that set it", () => {
    const { summary } = decide("b", pullRequest([DOC]));
    expect(summary).toContain("Risk Tier: low");
    expect(summary).toContain("docs/home-server.md: Docs");
  });
});

describe("a high-tier pull request", () => {
  it("fails until it carries the label", () => {
    expect(decide("b", pullRequest([DOC, SERVER]))).toMatchObject({ passes: false, takeLabelOff: false });
    expect(decide("b", pullRequest([DOC, SERVER], released))).toMatchObject({ passes: true, takeLabelOff: false });
  });

  it("isn't released by another label, or by one that is off again", () => {
    expect(decide("b", pullRequest([SERVER], { labels: ["bug"], events: [putOn(20, "bug")] })).passes).toBe(false);
    expect(decide("b", pullRequest([SERVER], { events: [putOn(20), takenOff(21)] })).passes).toBe(false);
  });

  it("has a summary with the tier, only the files that set it, and how it's released", () => {
    const held = decide("b", pullRequest([DOC, SERVER])).summary;
    expect(held).toContain("Risk Tier: high");
    expect(held).toContain("src/server.ts: not listed as low");
    expect(held).not.toContain("docs/home-server.md");
    expect(held).toContain("Held");
    expect(held).toContain("`owner-approved`");

    const { summary } = decide("b", pullRequest([DOC, SERVER], released));
    expect(summary).toContain("Risk Tier: high");
    expect(summary).toContain("src/server.ts: not listed as low");
    expect(summary).toContain("Released");
    expect(summary).not.toContain("Held");
  });

  it("has a summary that names the commit it was released at", () => {
    const headSha = "0123456789abcdef0123456789abcdef01234567";
    const { summary } = decide(headSha, pullRequest([SERVER], { ...released, headSha, activity: [push(10, "a", headSha)] }));
    expect(summary).toContain("commit `0123456`");
  });
});

describe("a release", () => {
  const held = { passes: false, takeLabelOff: true };
  const counts = { passes: true, takeLabelOff: false };
  const cannotTell = { passes: false, takeLabelOff: false };

  it("ends when a commit arrives after it, and the label comes off", () => {
    const { summary, ...decision } = decide("b", pullRequest([SERVER], labelled(putOn(5))));
    expect(decision).toMatchObject(held);
    expect(summary).toContain("Held");
    expect(summary).toContain("the newest commit arrived after it was put on");
  });

  it("ends when a push goes back to a commit that it was for", () => {
    const activity = [push(30, "c", "b"), push(25, "b", "c"), push(10, "a", "b")];
    expect(decide("b", pullRequest([SERVER], { ...released, activity }))).toMatchObject(held);
  });

  it("ends on a low-tier pull request too, which passes all the same", () => {
    expect(decide("b", pullRequest([DOC], labelled(putOn(5))))).toMatchObject({ passes: true, takeLabelOff: true });
  });

  it("goes by when the label was last put on", () => {
    expect(decide("b", pullRequest([SERVER], labelled(putOn(5), takenOff(11), putOn(20), putOn(22, "bug"))))).toMatchObject(counts);
    expect(decide("b", pullRequest([SERVER], labelled(putOn(5), putOn(20, "bug"))))).toMatchObject(held);
  });

  it("ends when the base branch changes, since that changes what would be merged", () => {
    for (const event of ["base_ref_changed", "automatic_base_change_succeeded"]) {
      const { summary, ...decision } = decide("b", pullRequest([SERVER], labelled(putOn(20), happened(21, event))));
      expect(decision).toMatchObject(held);
      expect(summary).toContain("the base branch changed after it was put on");
      expect(decide("b", pullRequest([SERVER], labelled(happened(19, event), putOn(20))))).toMatchObject(counts);
    }
  });

  it("stays through closing and reopening, and through deleting the branch and restoring it", () => {
    const events = [putOn(20), happened(21, "closed"), happened(30, "reopened")];
    expect(decide("b", pullRequest([SERVER], labelled(...events)))).toMatchObject(counts);
    const activity = [push(29, NONE, "b"), push(22, "b", NONE), push(10, "a", "b")];
    expect(decide("b", pullRequest([SERVER], { ...labelled(...events), activity }))).toMatchObject(counts);
  });

  it("ends when the pull request is reopened with a commit that was pushed while it was closed", () => {
    const activity = [push(25, "a", "b"), push(1, NONE, "a")];
    // While it's closed, the pull request still shows the commit it had.
    for (const label of [putOn(20), putOn(27)]) {
      const events = [happened(22, "closed"), happened(30, "reopened"), label].sort((a, b) => a.at - b.at);
      expect(decide("b", pullRequest([SERVER], { ...labelled(...events), activity }))).toMatchObject(held);
    }
    expect(decide("b", pullRequest([SERVER], { ...labelled(happened(22, "closed"), happened(30, "reopened"), putOn(31)), activity }))).toMatchObject(counts);
  });

  it.each([
    ["GitHub doesn't list the newest commit's push yet", { ...released, activity: [push(1, NONE, "a")] }],
    ["GitHub lists a later push than the newest commit's", { ...released, activity: [push(30, "b", "c"), push(10, "a", "b")] }],
    ["GitHub doesn't say when the label was put on", labelled()],
    ["GitHub says last that the label was taken off", labelled(putOn(20), takenOff(21))],
    ["the label and the commit came in the same second", labelled(putOn(10))],
    ["the label and a new base came in the same second", labelled(putOn(20), happened(20, "base_ref_changed"))],
  ])("doesn't count, but the label stays, when %s", (_, state) => {
    const { summary, ...decision } = decide("b", pullRequest([SERVER], state));
    expect(decision).toMatchObject(cannotTell);
    expect(summary).toContain("can't tell");
    expect(summary).toContain("the product owner takes the label off and puts it on again");
  });

  it("can't be made when GitHub shows nothing of the branch, and the summary says what to do instead", () => {
    const { summary, ...decision } = decide("b", pullRequest([SERVER], { ...released, activity: [] }));
    expect(decision).toMatchObject(cannotTell);
    expect(summary).toContain("can't be released");
    expect(summary).toContain("open a new pull request");
    // Neither would do anything.
    expect(summary).not.toMatch(/Held|put/);
  });
});

describe("a pull request that changed while the gate ran", () => {
  it("fails on the old commit, and leaves the label to the new commit's own run", () => {
    for (const files of [[DOC], [SERVER]]) {
      const { summary, ...decision } = decide("b", pullRequest(files, { ...labelled(putOn(5)), headSha: "c" }));
      expect(decision).toEqual({ passes: false, takeLabelOff: false, readAgain: false });
      expect(summary).toContain("newer commit");
    }
  });
});

describe("a pull request that now goes to another branch than `main`", () => {
  it("fails whatever it changes, and leaves its label alone", () => {
    for (const files of [[DOC], [SERVER]]) {
      for (const label of [{}, released, labelled(putOn(5))]) {
        const { summary, ...decision } = decide("b", pullRequest(files, { ...label, base: "other" }));
        expect(decision).toEqual({ passes: false, takeLabelOff: false, readAgain: false });
        expect(summary).toContain("doesn't go to `main` any more");
      }
    }
  });
});

describe("a pull request from a fork", () => {
  it("is high whatever it changes, and passes once released", () => {
    const { passes, summary } = decide("b", pullRequest([DOC], { fromFork: true }));
    expect(passes).toBe(false);
    expect(summary).toContain("Risk Tier: high");
    expect(summary).toContain("from a fork");
    expect(decide("b", pullRequest([DOC], { fromFork: true, ...released })).passes).toBe(true);
  });
});

describe("a pull request whose files GitHub doesn't all list", () => {
  it("is high when the list is shorter or longer than the pull request's own count", () => {
    for (const fileCount of [0, 2]) {
      const { passes, summary } = decide("b", pullRequest([DOC], { fileCount }));
      expect(passes).toBe(false);
      expect(summary).toContain("Risk Tier: high");
      expect(summary).toContain("every file");
    }
  });

  it("is high at the 3000 files where GitHub's list stops", () => {
    const files = (length: number) => Array.from({ length }, (_, i): ChangedFile => ({ path: `docs/${i}.md`, status: "added" }));
    expect(decide("b", pullRequest(files(2999))).passes).toBe(true);
    expect(decide("b", pullRequest(files(3000))).passes).toBe(false);
  });

  it("is high when it lists none", () => {
    const { passes, summary } = decide("b", pullRequest([]));
    expect(passes).toBe(false);
    expect(summary).toContain("no changed files");
  });
});

it("can't be made to write its own lines in the summary by a file's name", () => {
  const { summary } = decide("b", pullRequest([{ path: "docs/a\n```\n# Released\u202e.md", status: "added" }]));
  expect(summary).toContain("docs/a\\u{a}```\\u{a}# Released\\u{202e}.md");
});
