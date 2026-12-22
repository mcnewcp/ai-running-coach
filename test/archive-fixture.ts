import { join } from "node:path";
import { type ArchiveSource, folderArchive } from "../src/import";

// The synthetic archive in test/fixtures/archive: the private archive repo's
// shape, with no real Athlete Record data.

/** Where the synthetic archive is on disk. */
export const FIXTURE_FOLDER = join(import.meta.dirname, "fixtures/archive");

/** The synthetic archive as it is. */
export const fixture: ArchiveSource = folderArchive(FIXTURE_FOLDER);

/** The synthetic archive, with `changes` applied: a file's new text, or null to leave it out. */
export function archiveFixture(changes: Record<string, string | null>): ArchiveSource {
  return {
    read: (path) => (path in changes ? changes[path]! : fixture.read(path)),
    list: (prefix) => fixture.list(prefix).filter((path) => changes[path] !== null),
  };
}
