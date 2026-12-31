/**
 * Which of `messages` have `quote` in them, word for word, by their place in
 * the list. Only whitespace may differ. It has to start and end with whole
 * words and numbers: neither "a cap of 22" nor "a cap of 22." is what was said
 * if that was "a cap of 22.5", and "I can" isn't if it was "I can't".
 */
export function quotedIn(messages: string[], quote: string): number[] {
  const words = oneSpaced(quote);
  if (!/[\p{L}\p{N}]/u.test(words)) return [];
  return messages.flatMap((message, index) => (hasWhole(oneSpaced(message), words) ? [index] : []));
}

const oneSpaced = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * Words and numbers, with the marks inside them: "22.5", "18:30", "20–24",
 * "can't", "well-earned". A number has the sign and the point it starts with,
 * as in "-5" and ".5".
 */
const WHOLE =
  /(?:(?<![\p{L}\p{M}\p{N}])[-−‐‑–](?=\.?\p{N})|(?<![\p{L}\p{M}\p{N}.])\.(?=\p{N}))*(?:[\p{L}\p{M}\p{N}]|(?<=\p{N})[.,:/–](?=\p{N})|(?<=[\p{L}\p{M}\p{N}])['’\-‐‑](?=[\p{L}\p{N}]))+/gu;

/** Markdown's emphasis, which can end inside a word or a number, as in "**22**.5". */
const EMPHASIS = /[*_~`]/g;

/** Whether `quote` is somewhere in `message` without cutting a word or a number in two. */
function hasWhole(message: string, quote: string): boolean {
  const wholes = [...message.replace(EMPHASIS, "").matchAll(WHOLE)].map(({ 0: whole, index }) => ({ from: index, to: index + whole.length }));
  const cuts = (at: number) => {
    const place = message.slice(0, at).replace(EMPHASIS, "").length;
    return wholes.some(({ from, to }) => from < place && place < to);
  };
  for (let at = message.indexOf(quote); at >= 0; at = message.indexOf(quote, at + 1)) {
    if (!cuts(at) && !cuts(at + quote.length)) return true;
  }
  return false;
}
