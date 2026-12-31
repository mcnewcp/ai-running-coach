import { homedir } from "node:os";

/**
 * `text` without what Claude Code tells every session about whoever is logged
 * in, in case the coach repeats it: their email address, and paths in their
 * home directory. The Walkthrough is public, and nothing synthetic needs either.
 */
export const withoutPrivate = (text: string, home = homedir()): string =>
  text.replaceAll(home, "~").replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, "[an email address]");
