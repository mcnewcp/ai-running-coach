import type { Verdict } from "../expectations";

export const VERDICTS: Record<Verdict, string> = { passed: "✅ Passed", failed: "❌ Failed", unclear: "❔ Unclear" };

/** `text` as a quotation, so that none of it reads as the Walkthrough's own. */
export const quoted = (text: string): string => text.split("\n").map((line) => `> ${line}`.trimEnd()).join("\n");

/** `text` as it is, whatever backticks it has in it. `language` is what to colour it as. */
export function verbatim(text: string, language = "text"): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map(([run]) => run.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${language}\n${text}\n${fence}`;
}

export const list = (items: string[]): string => items.map((item) => `- ${item}`).join("\n");
