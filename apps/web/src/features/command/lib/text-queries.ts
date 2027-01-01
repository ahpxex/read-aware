/** Scripts that write a word in one or two characters. */
const DENSE_SCRIPT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/**
 * The ways a book may print the words typed. The text of books is matched
 * letter for letter: a word also begins a sentence or stands in a heading, and
 * an apostrophe typed straight is printed curved. Nothing for what is too
 * short to look for through whole books.
 */
export function textQueries(typed: string): string[] {
  const query = typed.replace(/\s+/g, " ").trim();
  if (Array.from(query).length < (DENSE_SCRIPT.test(query) ? 2 : 3)) return [];
  const lower = query.toLowerCase();
  const cases = [query, lower, lower.replace(/^\p{L}/u, (letter) => letter.toUpperCase()), query.toUpperCase()];
  return [...new Set(cases.flatMap((words) => [words, words.replace(/'/g, "’")]))];
}
