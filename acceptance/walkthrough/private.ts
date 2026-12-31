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

/** Names of a user or a machine that say nothing about whose they are, and that the Walkthrough or a coach may need as words. */
const ORDINARY = new Set(["runner", "coach", "judge", "claude", "root", "user", "admin", "node", "ubuntu", "debian", "localhost", "name", "path", "id"]);

/** What can be in a path that isn't in quotes. */
const IN_PATH = String.raw`[^\s/"'\x60<>|()[\]{},;:*?!&]`;
const NOT_IN_A_WORD = String.raw`(?<![\p{L}\p{N}_.\-/\]])`;

/**
 * `text` without what Claude Code tells every session about the machine and
 * whoever is logged in, in case the coach repeats it: their email address and
 * username, paths, ids and the machine's name. The Walkthrough is public, and
 * nothing synthetic needs any of them. A path in the checkout becomes one in
 * the repo.
 */
export function withoutPrivate(text: string, { home, temporary, checkout, host, release, user }: Machine = HERE): string {
  const roots = [home, temporary].filter((path) => path.length > 1);
  const root = roots.map(literal).join("|");
  const dashed = roots.map((path) => literal(path.replace(/[^A-Za-z0-9]/g, "-"))).join("|");
  const names = [host, host.split(".")[0]!, user].filter((name) => name.length > 1 && !ORDINARY.has(name.toLowerCase()));
  const without: [RegExp, string | ((...found: string[]) => string)][] = [
    [regex(`${literal(join(checkout, "/"))}(?=${IN_PATH})`), ""],
    // In quotes it ends where they do, spaces or not.
    [regex(String.raw`(["'\x60])(?:file://)?(?:~/|(?:${root})(?=/)|/(?!dev/null)${IN_PATH}+/)[^\n]*?(?=\\?\1)`), (_, quote) => `${quote}[a path]`],
    [regex(String.raw`${NOT_IN_A_WORD}(?:file://)?(?:~(?=/)|(?:${root})(?![\p{L}\p{N}_\-]))(?:/${IN_PATH}*)*`), pathOnly],
    // As Claude Code names a folder's own folder.
    [regex(String.raw`(?<![\p{L}\p{N}_\-])(?:${dashed})(?![\p{L}\p{N}_])[\w\-]*`), "[a path]"],
    [regex(String.raw`${NOT_IN_A_WORD}(?:file://)?(?:/(?!dev/null)${IN_PATH}+)(?:/${IN_PATH}+)+/?`), pathOnly],
    [regex(String.raw`[\p{L}\p{N}_.+\-]+(?:\\?@(?:&#8203;)?|%40|&#64;)[\p{L}\p{N}\-]+(?:\.[\p{L}\p{N}\-]+)+`), "[an email address]"],
    [/(?<![\w-])[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}(?![\w-])/gi, "[an id]"],
    ...(release ? [[regex(literal(release)), "[a version]"] as [RegExp, string]] : []),
    ...names.map((name): [RegExp, string] => [regex(String.raw`(?<![\p{L}\p{N}_])${literal(name)}(?![\p{L}\p{N}_])`), "[a name]"]),
  ];
  return without.reduce((left, [what, instead]) => left.replace(what, instead as string), text);
}

/** Leaves out the path, but not the end of the sentence it's in. */
const pathOnly = (path: string): string => `[a path]${/(?<=[^/.])[.…]+$/.exec(path)?.[0] ?? ""}`;

const regex = (source: string) => new RegExp(source, "giu");

const literal = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|/]/g, String.raw`\$&`);

function username(): string {
  try {
    return userInfo().username;
  } catch {
    // A user who isn't in the machine's list has no name.
    return "";
  }
}
