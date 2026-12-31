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

/** The first distance in a cell, in miles, or null if it has none. What's struck out isn't there any more. */
export function milesIn(cell: string): number | null {
  const [, miles] = /(?<![\d.,]|\d\s?[-–]\s?)(\d*\.?\d+)\s*(?:mi|miles?)\b/i.exec(plain(cell)) ?? [];
  return miles === undefined ? null : Number(miles);
}

const plain = (cell: string): string => cell.replace(/~~.*?~~/g, "").replace(/[*_`]/g, "").replace(/\s+/g, " ").trim();

function beginsWith(name: string, words: string): boolean {
  const [has, wanted] = [plain(name).toLowerCase(), plain(words).toLowerCase()];
  return has.startsWith(wanted) && !/^[\p{L}\p{N}]/u.test(has.slice(wanted.length));
}
