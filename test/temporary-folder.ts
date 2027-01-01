import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";
import { unfit } from "../acceptance/claude/fence";

/**
 * Where the tests' folders go: the temporary folder, unless the real coach
 * would refuse to start there. An agent's own is like that, and then its tests
 * would fail for a reason that has nothing to do with them.
 */
const PLACE = unfit(join(tmpdir(), "coach")) === null ? tmpdir() : "/tmp";

/** An empty folder of the test's own, with `name` in its name. It goes when the test finishes. */
export function temporaryFolder(name: string): string {
  const folder = mkdtempSync(join(PLACE, `ai-running-coach-${name}-`));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}
