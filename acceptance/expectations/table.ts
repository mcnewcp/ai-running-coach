// What a Markdown table holds, by the names of its rows and columns.

/** Every cell of the tables in `text` whose row and column begin with these words, as it's written. */
export function cellsAt(text: string, row: string, column: string): string[] {
  const lines = text.split(/\r\n?|\n/);
  return lines.flatMap((line, index) => {
    if (!RULE.test(line) || !lines[index - 1]?.includes("|")) return [];
    const rest = lines.slice(index + 1);
    const end = rest.findIndex((line) => !line.includes("|"));
    const rows = rest.slice(0, end < 0 ? undefined : end).map(cellsOf);
    const columns = cellsOf(lines[index - 1]!).flatMap((name, at) => (beginsWith(name, column) ? [at] : []));
    return rows.filter(([name = ""]) => beginsWith(name, row)).flatMap((cells) => columns.map((at) => cells[at] ?? ""));
  });
}

/** The line under a table's head. */
const RULE = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

const cellsOf = (line: string): string[] => line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "").split(/(?<!\\)\|/).map((cell) => cell.trim());

/**
 * The distance that a cell gives, in miles, as its owner would read it: of a
 * change it's the new one, and what's struck out, what it was and what a part
 * of it is don't count. Null if it gives none, or can be read in several ways.
 */
export function milesIn(cell: string): number | null {
  const asides: string[] = [];
  const own = newest(plain(cell).replace(/\(([^()]*)\)/g, (_, aside: string) => (asides.push(aside), " ")));
  // "8 mi (now 11 mi)" says two things.
  const other = asides.filter((aside) => /[→⇒=+]|->|\bnow\b/i.test(aside)).map(newest).some((miles) => miles !== undefined && miles !== own);
  return (other ? null : own === undefined ? newest(asides.join("; ")) : own) ?? null;
}

/** So many miles, or null if that can't be told. Undefined if nothing is said of it. */
type Miles = number | null | undefined;

/** What `text` says after its last arrow, equals sign or "now", or else before that. */
function newest(text: string): Miles {
  const parts = text.split(/(→|⇒|[-=]>|=|\bnow\b)/i);
  for (let at = parts.length - 1; at > 0; at -= 2) {
    const [part, sign] = [parts[at]!, parts[at - 1]!];
    const miles = milesSaid(part);
    if (miles !== undefined) return miles;
    // To something else than a distance, or to a number that may be one.
    if ((/[→⇒>]/.test(sign) && part.trim() !== "") || /^\s*\d*\.?\d+(?![\d.:]|\s*\p{L})/u.test(part)) return null;
  }
  return milesSaid(parts[0]!);
}

const DISTANCE = String.raw`(?<![\d.,])(\d*\.?\d+)\s*[-‐‑]?\s*(?:mi|miles?)\b`;
/** What makes a number one of a range, a sum or a choice, before it or after. */
const JOINED = String.raw`(?:\d\s*(?:[-–—+/&×x]|to\b|or\b|and\b)|\+)\s*`;
const MORE = String.raw`\s*\+\s*\d*\.?\d+(?![\d.]|\s*(?:[x×:]|(?:min(?:utes?)?|s|secs?|seconds?|m|km|strides?|hills?|sprints?|reps?|drills?)\b))`;

const SAID = new RegExp(`(${JOINED})?${DISTANCE}(${MORE})?`, "gi");
const PAST = new RegExp(String.raw`\b(?:was|were|from|instead of|rather than|not|no longer|originally|previously|formerly)\s+${DISTANCE}`, "gi");
const PART = new RegExp(String.raw`\b(?:with|incl(?:uding|\.)?|of which|last|first|final|middle)(?:\s+(?:the|last|first|final|middle))*\s+${DISTANCE}`, "gi");

function milesSaid(text: string): Miles {
  const current = text.replace(PAST, " ");
  const whole = [...current.replace(PART, " ").matchAll(SAID)];
  const said = whole.length > 0 ? whole : [...current.matchAll(SAID)];
  if (said.some(([, joined, , more]) => joined || more)) return null;
  const miles = new Set(said.map(([, , number]) => Number(number)));
  return miles.size > 1 ? null : [...miles][0];
}

const plain = (cell: string): string => cell.replace(/~~.*?~~/g, "").replace(/[*_`]/g, "").replace(/&nbsp;|\s+/g, " ").trim();

function beginsWith(name: string, words: string): boolean {
  const [has, wanted] = [plain(name).toLowerCase(), plain(words).toLowerCase()];
  return has.startsWith(wanted) && !/^[\p{L}\p{N}]/u.test(has.slice(wanted.length));
}
