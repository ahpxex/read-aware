/** Scripts that write a word in one or two characters. */
const DENSE_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/**
 * The words typed, as the text of books is searched for them. Null for what
 * is too short to look for through whole books.
 */
export function textQuery(typed: string): string | null {
  const query = typed.replace(/\s+/g, " ").trim();
  return Array.from(query).length < (DENSE_SCRIPT.test(query) ? 2 : 3) ? null : query;
}
