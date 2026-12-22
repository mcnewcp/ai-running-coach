// What a new document, and any new folder it's in, may be called. The vault is
// synced to the runner's other devices and linked in Obsidian, so a name has to
// work on all of them, not only where the server runs. Documents that exist
// already keep whatever name the runner gave them.

/** The longest a file name can be, in bytes. */
const MAX_NAME_BYTES = 255;

/** Refused by Windows and Android: https://learn.microsoft.com/windows/win32/fileio/naming-a-file */
const FILESYSTEM = /[<>:"\\|?*]/;
/** May not work in a link: https://help.obsidian.md/links */
const LINK = /[#^[\]]|%%/;
/** Windows keeps these for devices, whatever their case or extension. */
const DEVICE = /^(con|prn|aux|nul|(com|lpt)[1-9\u00b9\u00b2\u00b3])(\.|$)/i;

/** Why a new document can't be at the path made of `segments`, or undefined if it can. */
export function newNameProblem(segments: string[]): string | undefined {
  for (const [index, segment] of segments.entries()) {
    const character = (FILESYSTEM.exec(segment) ?? LINK.exec(segment))?.[0];
    if (character) return `a new name can't have ${character} in it, because other devices or Obsidian's links don't accept it`;
    const stem = index === segments.length - 1 ? segment.replace(/\.md$/, "") : segment;
    if (/^\s|[\s.]$/.test(stem)) return "a new name can't start with a space, or end with a space or a dot";
    if (DEVICE.test(segment)) return `Windows doesn't accept the name "${segment}"`;
    if (new TextEncoder().encode(segment).length > MAX_NAME_BYTES) return "a folder or file name in it is too long";
    if (!segment.isWellFormed()) return "it has a character that can't be stored";
  }
  return undefined;
}

/**
 * Whether two names of a folder or a file are one name to a device that
 * ignores case, as phones, Macs and Windows do. It also treats an accented
 * letter the same however it's encoded, as Macs do.
 */
export function isSameName(a: string, b: string): boolean {
  const key = (name: string) => name.normalize("NFC").toLowerCase();
  return key(a) === key(b);
}
