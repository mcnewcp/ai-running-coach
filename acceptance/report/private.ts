import { homedir, hostname, release, tmpdir, userInfo } from "node:os";
import { join, resolve } from "node:path";

/** What tells this machine, and whoever is logged in, from others. */
export type Machine = { home: string; temporary: string; checkout: string; host: string; release: string; user: string };

const HERE: Machine = {
  home: homedir(),
  temporary: tmpdir(),
  checkout: resolve(import.meta.dirname, "../.."),
  host: hostname(),
  release: release(),
  user: username(),
};

/** Names of a user or a machine that say nothing about whose they are, and that the Acceptance Report or a coach may need as words. */
const ORDINARY = new Set(["runner", "coach", "judge", "claude", "root", "user", "admin", "node", "ubuntu", "debian", "localhost", "name", "path", "id"]);

/** What can be in a path that isn't in quotes. */
const IN_PATH = String.raw`[^\s/"'\x60<>|()[\]{},;:*?!&]`;
/** The end of a word or of another path, with the marks that can close it, as in `70%` and `**Easy**`. A slash after that is one between words. */
const NOT_AFTER_A_WORD = String.raw`(?<![\p{L}\p{N}.\-/%)\]}][*_~"'\x60]{0,6})`;
/** A file's extension. */
const EXTENSION = String.raw`\.[a-z][a-z0-9]{0,7}`;
/**
 * How a path goes on after a space in it: a few words up to its next slash, or
 * up to a file's extension, or else over words with a capital if the name began
 * with one. After an extension or a full stop it's over.
 */
const AFTER_A_SPACE = String.raw`(?:(?<!${EXTENSION}|[./…])(?: +(?!\d+/\d)${IN_PATH}+){1,4}?(?:(?:/+${IN_PATH}*)+|(?<=${EXTENSION})(?=[.…]*(?!${IN_PATH}))))*(?:(?<=(?-i:/\p{Lu})${IN_PATH}*)(?<!${EXTENSION}|[./…])(?:(?-i: \p{Lu})${IN_PATH}*)+)?`;
/** Any absolute path but `/dev/null`, as far as its first folder. In a permission rule it starts with two slashes, but a URL does too after its colon. */
const ABSOLUTE = String.raw`(?:file:/{1,3}|(?<!:)//|/)(?!/|dev/null)${IN_PATH}+`;

/**
 * `text` without what Claude Code tells every session about the machine and
 * whoever is logged in, in case the coach repeats it: their email address and
 * username, paths, ids and the machine's name. The Acceptance Report is public, and
 * nothing synthetic needs any of them. A path in the checkout becomes one in
 * the repo.
 *
 * It goes by how a text is written, so give it the text itself and not the
 * JSON of it, where a line break is `\n` and reads as part of a word.
 */
export const withoutPrivate = (text: string, machine?: Machine): string =>
  (machine ? rulesFor(machine) : RULES).reduce((left, [what, instead]) => left.replace(what, instead as string), text);

/** `value` as JSON, without what's private in any of its texts. */
export const jsonWithoutPrivate = (value: unknown): string =>
  JSON.stringify(value, (_, item: unknown) => (typeof item === "string" ? withoutPrivate(item) : item));

type Rule = [RegExp, string | ((...found: string[]) => string)];

function rulesFor({ home, temporary, checkout, host, release, user }: Machine): Rule[] {
  // Longest first, so that one in another is taken for itself.
  const roots = [home, temporary, checkout].filter((path) => path.length > 1).sort((a, b) => b.length - a.length);
  const root = roots.map(slashed).join("|");
  // `/tmp` by itself can also be the end of another path, as in `Resources/tmp.md`.
  const itself = roots.map((path) => (path.lastIndexOf("/") > 0 ? "" : NOT_AFTER_A_WORD) + slashed(path)).join("|");
  const dashed = roots.map((path) => literal(path.replace(/[^A-Za-z0-9]/g, "-"))).join("|");
  const names = [host, host.split(".")[0]!, user].filter((name) => name.length > 1 && !ORDINARY.has(name.toLowerCase()));
  return [
    // Unless it leaves the checkout again.
    [regex(String.raw`(?<![\p{L}\p{N}_.\-/\]])(?:file:)?${slashed(checkout)}/+(?=${IN_PATH})(?!(?:${IN_PATH}*/+)*\.\.(?!${IN_PATH}))`), ""],
    // In quotes it ends where they do, spaces or not.
    [regex(String.raw`(["'\x60])(?:file:)?(?:~/|(?:${root})(?=/))[^\n]*?(?=\\?\1)`), (_, quote) => `${quote}[a path]`],
    [regex(String.raw`${NOT_AFTER_A_WORD}(["'\x60])${ABSOLUTE}/[^\n]*?(?=\\?\1)`), (_, quote) => `${quote}[a path]`],
    // The places that are known, whatever they come right after, or are in themselves.
    [regex(String.raw`(?:file:)?(?:(?:/+${IN_PATH}+)*?(?:${root})(?=/)|${NOT_AFTER_A_WORD}~(?=/))(?:/+${IN_PATH}*)+${AFTER_A_SPACE}`), pathOnly],
    [regex(String.raw`(?:file:)?(?:${itself})(?![\p{L}\p{N}_\-])${IN_PATH}*`), pathOnly],
    // As Claude Code names a folder's own folder.
    [regex(String.raw`(?<![\p{L}\p{N}_\-])(?:${dashed})(?![\p{L}\p{N}_])[\w\-]*`), "[a path]"],
    [regex(String.raw`${NOT_AFTER_A_WORD}${ABSOLUTE}(?:/+${IN_PATH}+)+/?${AFTER_A_SPACE}`), pathOnly],
    // After a closing mark only where a system keeps its folders: `(easy)/steady/tempo` is words.
    [regex(String.raw`(?<![\p{L}\p{N}_.\-/])/+(?:etc|home|media|mnt|opt|private|root|srv|tmp|Users|usr|var|Volumes)(?:/+${IN_PATH}+)+/?${AFTER_A_SPACE}`), pathOnly],
    // The last part of a domain starts with a letter, and that of `3x8@67.5kg` doesn't. Or it's an IP address.
    [regex(String.raw`(?<![\p{L}\p{N}_.+\-])[\p{L}\p{N}_.+\-]+(?:\\?@(?:&#8203;)?|%40|&#64;)(?:[\p{L}\p{N}\-]+(?:\.[\p{L}\p{N}\-]+)*\.\p{L}[\p{L}\p{N}\-]+|\d{1,3}(?:\.\d{1,3}){3}(?!\.?\d)|\[[0-9a-f:.]+\])`), "[an email address]"],
    [/(?<![\w-])[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(?![\w-])/gi, "[an id]"],
    ...(release ? [[regex(literal(release)), "[a version]"] as Rule] : []),
    ...names.map((name): Rule => [regex(String.raw`(?<![\p{L}\p{N}_])${literal(name)}(?![\p{L}\p{N}_])`), "[a name]"]),
  ];
}

/** Leaves out the path, but not the end of the sentence it's in. */
const pathOnly = (path: string): string => `[a path]${/(?<=[^/.])[.…]+$/.exec(path)?.[0] ?? ""}`;

const regex = (source: string) => new RegExp(source, "giu");

const literal = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/]/g, String.raw`\$&`);

/** The path of a folder that's known, with one slash or several wherever it has one. */
const slashed = (path: string): string => literal(path).replaceAll(String.raw`\/`, "/+");

const RULES = rulesFor(HERE);

function username(): string {
  try {
    return userInfo().username;
  } catch {
    // A user who isn't in the machine's list has no name.
    return "";
  }
}
