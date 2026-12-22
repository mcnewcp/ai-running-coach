import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onTestFinished } from "vitest";

/** An empty folder of the test's own, with `name` in its name. It goes when the test finishes. */
export function temporaryFolder(name: string): string {
  const folder = mkdtempSync(join(tmpdir(), `ai-running-coach-${name}-`));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  return folder;
}
