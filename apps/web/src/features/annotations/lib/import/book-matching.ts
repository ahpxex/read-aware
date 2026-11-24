/**
 * Which library book an imported book is. Other apps know a book by its
 * title and authors as they read them, often decorated: a subtitle, an
 * edition in brackets, authors reordered ("Herbert, Frank") or with their
 * native names. A book matches when its main title is the same once that
 * decoration is set aside, and, if both sides name authors, when an author
 * is shared. When that leaves more than one book, or none, the user chooses.
 */

export type ShelfBookIdentity = { id: string; title: string; author?: string | null };

/** Brackets carrying editions, series or native names: "(…)", "（…）", "[…]", "【…】", "〔…〕". */
const BRACKETED = /\s*[(（[【〔][^()（）[\]【】〔〕]*[)）\]】〕]\s*/gu;
const fold = (text: string) =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}\s]+/gu, "");

/** The title without decoration: bracketed parts and anything after a subtitle separator. */
export function mainTitle(title: string): string {
  let text = title.normalize("NFKC");
  for (let previous = ""; previous !== text; ) {
    previous = text;
    text = text.replace(BRACKETED, " ");
  }
  const main = text.split(/\s*[:：|｜]\s*|\s+[-–—]\s+|——/u)[0] ?? text;
  return fold(main) || fold(text) || fold(title);
}

/**
 * The words of a book's author line, so "Herbert, Frank", "Frank Herbert"
 * and "Frank Herbert; Brian Herbert" share one. A name written without
 * spaces (Chinese, Japanese) is one word.
 */
function authorWords(author: string): Set<string> {
  return new Set(
    author
      .normalize("NFKC")
      .toLowerCase()
      // A bracketed name is the same author's other spelling: its words count too.
      .split(/[\s,;；&、/.·・•\-()（）[\]【】〔〕]+/u)
      .map(fold)
      // Initials and particles ("j", "de") say nothing about who wrote it.
      .filter((word) => word.length > 1 && !["and", "und", "et", "de", "la", "van", "von"].includes(word)),
  );
}

function sharesAuthor(a: string[], b: string | null | undefined): boolean | undefined {
  const theirs = authorWords(b ?? "");
  const ours = authorWords(a.join(";"));
  if (!theirs.size || !ours.size) return undefined;
  return [...ours].some((word) => theirs.has(word));
}

/** The one shelf book an imported book is, or null when it is unclear. */
export function matchShelfBook(
  source: { title: string; authors: string[] },
  shelf: readonly ShelfBookIdentity[],
): string | null {
  const main = mainTitle(source.title);
  if (!main) return null;
  const full = fold(source.title);
  const titled = shelf.filter((book) => mainTitle(book.title) === main || fold(book.title) === full);
  // An author both sides name that differs means another book of the same title.
  const candidates = titled.filter((book) => sharesAuthor(source.authors, book.author) !== false);
  if (candidates.length === 1) return candidates[0].id;
  const byAuthor = candidates.filter((book) => sharesAuthor(source.authors, book.author) === true);
  if (byAuthor.length === 1) return byAuthor[0].id;
  const exact = candidates.filter((book) => fold(book.title) === full);
  return exact.length === 1 ? exact[0].id : null;
}
