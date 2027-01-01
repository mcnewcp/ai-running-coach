import type { Verdict } from "../expectations";
import { withoutPrivate } from "./private";

export const VERDICTS: Record<Verdict, string> = { passed: "✅ Passed", failed: "❌ Failed", unclear: "❔ Unclear" };

/** What Markdown takes for the end of a line. */
const LINE_END = /\r\n?|\n/;

/**
 * `text` without what does something on GitHub rather than say something: HTML,
 * a comment for one, which could hide what follows, `@name`, which would
 * notify whoever is called that, and `#14` or `GH-14`, which would link that
 * issue and be noted in it. A backslash or an entity for the @ doesn't prevent
 * that, but a space with no width after it does. What's private goes first,
 * because such a space in a path or a name would hide it.
 */
const inert = (text: string): string =>
  withoutPrivate(text)
    .replace(/&(?=#?\w+;)/g, "&amp;")
    .replace(/<(?=[a-z/!?])/gi, "&lt;")
    .replace(/(#|\bGH-)(?=\d)/gi, "$1&#8203;")
    .replace(/@(?=[a-z\d])/gi, "@&#8203;");

/** `text` in one line, for a title, a statement or an entry in a list. */
export const oneLine = (text: string): string => inert(withoutPrivate(text).replace(/\s+/g, " ").trim());

/** `text` as a quotation, so that none of it reads as the Acceptance Report's own. */
export const quoted = (text: string): string => inert(text).split(LINE_END).map((line) => `> ${line}`.trimEnd()).join("\n");

/** `text` after its name: beside it, or as a quotation under it if it has several lines. */
export const field = (name: string, text: string): string => `**${name}:**${LINE_END.test(text.trim()) ? `\n\n${quoted(text.trim())}` : ` ${oneLine(text)}`}`;

/** A path or the like as code. */
export const code = (text: string): string => `\`${text.replace(/[\s`]+/g, " ").trim()}\``;

/** `text` as it is, whatever backticks it has in it. `language` is what to colour it as. */
export function verbatim(text: string, language = "text"): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(([run]) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${text}\n${fence}`;
}

export const list = (items: string[]): string => items.map((item) => `- ${item}`).join("\n");
