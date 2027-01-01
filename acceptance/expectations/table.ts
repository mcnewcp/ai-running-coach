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
 * The distance that a cell gives, in miles, as its owner would read it: the
 * first one. What's struck out, what it was, and what follows in parentheses
 * or after a colon, or is marked as a part of it, don't count. Of a change from
 * one distance to another it's the new one. Null if it gives none, or can be
 * read in several ways: a wrong reading would pass what's wrong, and null never
 * does.
 */
export function milesIn(cell: string): number | null {
  const text = plain(cell).replace(NO_DISTANCE, " ").replace(PAST, " ");
  const without = text.replace(MARKED_PART, " ");
  // "Long run with 11 mi" has nothing else.
  return whole(new RegExp(DISTANCE, "i").test(without) ? without : text) ?? null;
}

/** So many miles, or null if that can't be told. Undefined if nothing is said of it. */
type Miles = number | null | undefined;

const DISTANCE = String.raw`(?<![\d.,])(\d*\.?\d+)\s*[-‐‑]?\s*(?:mi|miles?)\b`;
/** More is added to the distance before it. */
const ADDED = String.raw`(?:more|extra|added|longer|on top)\b`;
/** A pace, a heart rate, a limit or the week's total, which can have a number before "mi" or after "=". */
const NO_DISTANCE = new RegExp(
  [
    String.raw`\d+:\d\d(?:\s*[-–]\s*\d+:\d\d)?(?:\s*(?:/|per\b|a\b)?\s*(?:mi|miles?)\b)?`,
    String.raw`\b(?:HR|heart rate)\s*[<>≤≥=~]*\s*\d+(?:\s*[-–]\s*\d+)?(?:\s*bpm)?`,
    String.raw`[<>≤≥]=?\s*\d+(?:\s*bpm)?(?![\d.]|\s*mi)`,
    String.raw`\bweek\b[^,;()]*?${DISTANCE}|${DISTANCE}\s*(?:/\s*)?(?:week|wk)\b`,
    String.raw`(?:\bat|@)\s*${DISTANCE}(?=\s*(?:race\s+)?(?:pace|effort))`,
  ].join("|"),
  "gi",
);
const PAST = new RegExp(String.raw`\b(?:was|were|from|instead of|rather than|not|no longer|originally|previously|formerly)\s+${DISTANCE}`, "gi");
const MARKED_PART = new RegExp(
  String.raw`\b(?:with|incl(?:uding|\.)?|of which|last|first|final|middle)(?:\s+(?:the|last|first|final|middle))*\s+(?:\d+\s*[x×]\s*)?${DISTANCE}(?!\s*${ADDED})`,
  "gi",
);

/** What a cell or a part of it says: what's beside the distance only counts if it may say another. */
function whole(text: string): Miles {
  const asides: string[] = [];
  const aside = (_: string, said: string) => (asides.push(said), " ");
  const outside = text.replace(/\(([^()]*)\)/g, aside);
  const own = afterChange(outside.replace(new RegExp(`(?<=${DISTANCE}[^:]*):(.*)$`, "i"), (_, ...groups: string[]) => aside(_, groups[1]!)));
  if (own === undefined) return asides.length === 0 ? undefined : whole(asides.join("; "));
  return asides.some((said) => mayBeAnother(said, own)) ? null : own;
}

/** Whether an aside may say that the distance isn't `own`: "now 8 mi" does, and so does one that's longer, which can't be a part of it. */
function mayBeAnother(aside: string, own: Miles): boolean {
  const said = [...aside.matchAll(new RegExp(DISTANCE, "gi"))].map(([, miles]) => Number(miles));
  const changes = new RegExp(String.raw`=|${ARROW}|\b(?:now|new|instead|changed?|cut|make|actually|to\s+[\d.])`, "i").test(aside);
  // Without "mi" it may still be one: "now 11", or only "11" after a colon.
  if (said.length === 0) return /^\s*\d*\.?\d+\s*$/.test(aside) || (changes && afterChange(aside) === null);
  if (own === null || own === undefined || said.some((miles) => miles > own)) return true;
  return changes && afterChange(aside) !== own;
}

const ARROW = "(?:[→⇒➔➜➡⟶⟹]|[-=]>)";
const CHANGE = new RegExp(String.raw`^(.*)(?:${ARROW}|\bnow\b)(.*)$`, "i");

/** What `text` says after its last arrow or "now", or else before that. */
function afterChange(text: string): Miles {
  const [, before, after] = CHANGE.exec(text) ?? [];
  if (before === undefined || after === undefined) return afterEquals(text);
  const was = afterChange(before);
  const is = afterEquals(after);
  // A change of what can't be told, such as from one part of it to the next.
  if (was === null) return null;
  if (is !== undefined) return is;
  // To no run, or to a number that may be a distance.
  return /\d|\b(?:rest|off|cancel\w*|skip\w*|moved?|swap\w*|none|instead|cross)\b/i.test(after) ? null : was;
}

/** Of "8 mi + 3 mi = 11 mi" and "11 mi = 8 mi + 3 mi" it's the one that isn't a sum. */
function afterEquals(text: string): Miles {
  const [, before, after] = /^(.*)=(.*)$/.exec(text) ?? [];
  if (before === undefined || after === undefined) return said(text);
  const [left, right] = [afterEquals(before), said(after)];
  const bare = /^\s*\d*\.?\d+(?![\d.]|\s*\p{L})/u.test(after);
  if (typeof left !== "number") return right === undefined && bare ? null : (right ?? left);
  if (right === undefined) return bare ? null : left;
  return right === null || right <= left ? left : null;
}

/** What makes a number one of a range, a sum or a choice: before it, or somewhere after it without "mi". */
const JOINED = String.raw`(?:\d\s*(?:[-–—+/&×x]|to\b|or\b|and\b)|\+)\s*`;
const MORE = String.raw`.*?(?:\+|(?<!\d\s*)\b(?:or|and|plus|to)\b)\s*\d*\.?\d+(?:\s*[-–]\s*\d+)?(?![\d.]|\s*[x×]|\s*[-–]\s*\d)\s*(?:$|[^\p{L}\s]|(?:easy|steady|tempo|hard|recovery|long|at|km?|${ADDED})(?!\p{L}))`;
const SAID = new RegExp(`(${JOINED})?${DISTANCE}(${MORE})?`, "giu");
const EFFORT = String.raw`\s*(?:easy|steady|tempo|hard|recovery|warm|cool|at\b|@)`;
/** "11 mi long, 3 mi warm-up", but not "8 mi easy, 3 mi steady": those two are each a part. */
const PART_AFTER = new RegExp(String.raw`^(.*?${DISTANCE}(?!${EFFORT}).*?)[,;]\s*(?:\d+\s*[x×]\s*)?${DISTANCE}\s*(?:warm|cool|steady|tempo|hard|threshold|at\b|@)`, "i");

/** The one distance in `text`, leaving out a part that's said after it. */
function said(text: string): Miles {
  const [, before, first, part] = PART_AFTER.exec(text) ?? [];
  if (before !== undefined && Number(part) < Number(first)) return said(before);
  const all = [...text.matchAll(SAID)];
  if (all.some(([, joined, , more]) => joined || more)) return null;
  const miles = new Set(all.map(([, , number]) => Number(number)));
  return miles.size > 1 ? null : [...miles][0];
}

const plain = (cell: string): string => cell.replace(/~~.*?~~/g, "").replace(/[*_`]|==/g, "").replace(/&nbsp;|\s+/g, " ").trim();

function beginsWith(name: string, words: string): boolean {
  const [has, wanted] = [plain(name).toLowerCase(), plain(words).toLowerCase()];
  return has.startsWith(wanted) && !/^[\p{L}\p{N}]/u.test(has.slice(wanted.length));
}
