// What the judge is shown beside the conversation: a document, or the output
// of a call of one of the server's tools.
import { argsText } from "../calls";
import { documentPaths, documentText } from "../reading";
import type { Tools } from "../throwaway";
import type { ToolCall } from "../tool-call";
import { quotedIn } from "./quote";

export type Shown = {
  /** Empty if there's nothing: no such document, or an output with no values in it. */
  text: string;
  /** Whether `quote` is in it, word for word. What a field is called isn't: that's not the runner's or the coach's doing. */
  has(quote: string): boolean;
};

/** What `source` is called in the Acceptance Report. */
export const nameOf = (source: string | ToolCall): string => (typeof source === "string" ? source : `the output of ${source.tool}${argsText(source.args)}`);

/** What there is to show of `source`, which is a document's path or a call. Fails if the call does. */
export async function shownOf(source: string | ToolCall, tools: Tools): Promise<Shown> {
  if (typeof source === "string") {
    const text = (await documentPaths(tools)).includes(source) ? await documentText(tools, source) : "";
    return { text: text.trim() === "" ? "" : text, has: (quote) => quotedIn([text], quote).length > 0 };
  }
  const { failed, output } = await tools.call(source);
  if (failed) throw new Error(`${source.tool} failed: ${output}`);
  const groups = (source.tool === "query" ? rowsOf(output as QueryOutput) : [output]).map((value) => fieldsOf(value)).filter((fields) => fields.length > 0);
  return {
    text: groups.map((fields) => fields.map(inLines).join("\n")).join("\n\n"),
    has: (quote) => groups.flat().some(({ name, value }) => quotedIn([value], quote).length > 0 || (quotedIn([`${name}${value}`], quote).length > 0 && quotedIn([name], quote).length === 0)),
  };
}

/** What a judge, or an owner, would take for the end of a line. */
const LINE_END = /\r\n?|[\n\v\f\x85\u2028\u2029]/;

/** A field's value after its name. One of several lines is set in under it, or a line of a note such as "energy: 9" would read as another field. */
function inLines({ name, value }: { name: string; value: string }): string {
  const lines = value.split(LINE_END);
  return lines.length === 1 ? `${name}${value}` : [name.trimEnd(), ...lines.map((line) => `    ${line}`)].join("\n");
}

type QueryOutput = { columns: string[]; rows: unknown[][] };

const rowsOf = ({ columns, rows }: QueryOutput): object[] => rows.map((row) => Object.fromEntries(columns.map((column, index) => [column, row[index]])));

/** Every value in `value` that isn't empty, after the name of its field. */
function fieldsOf(value: unknown, at = ""): { name: string; value: string }[] {
  if (Array.isArray(value)) return value.flatMap((item, index) => fieldsOf(item, `${at}[${index}]`));
  if (typeof value === "object" && value !== null) return Object.entries(value).flatMap(([key, item]) => fieldsOf(item, at ? `${at}.${key}` : key));
  const text = String(value ?? "");
  return text.trim() === "" ? [] : [{ name: at ? `${at}: ` : "", value: text }];
}
