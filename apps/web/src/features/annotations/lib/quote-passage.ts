const OPENS = /^[“„‟"«»「『]/u;
const CLOSES = /[”“"»«」』]$/u;

/**
 * A passage as a list or a card quotes it. Dialogue marked with the book's own
 * quotation marks already is a quotation: a second pair round it reads as a
 * mistake (““No.””).
 */
export function quotePassage(text: string): string {
  const words = text.trim();
  return words.length > 1 && OPENS.test(words) && CLOSES.test(words) ? words : `“${words}”`;
}
