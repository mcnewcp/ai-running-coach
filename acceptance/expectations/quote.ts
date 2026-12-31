/**
 * Whether `quote` is in one of `messages`, word for word. Only whitespace may
 * differ. It has to start and end with whole words and numbers: "a cap of 22"
 * isn't what was said if that was "a cap of 22.5".
 */
export function isQuoteFrom(messages: string[], quote: string): boolean {
  const words = oneSpaced(quote);
  if (!/[\p{L}\p{N}]/u.test(words)) return false;
  const start = /^[\p{L}\p{N}]/u.test(words) ? String.raw`(?<![\p{L}\p{N}]|\p{N}[.,:])` : "";
  const end = /[\p{L}\p{N}]$/u.test(words) ? String.raw`(?![\p{L}\p{N}]|[.,:]\p{N})` : "";
  const whole = new RegExp(`${start}${literal(words)}${end}`, "u");
  return messages.some((message) => whole.test(oneSpaced(message)));
}

const oneSpaced = (text: string) => text.replace(/\s+/g, " ").trim();

/** `text` as a pattern for just that text. */
const literal = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
