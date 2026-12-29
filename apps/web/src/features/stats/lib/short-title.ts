import type { LibraryBook } from "@/features/library";

/** A title without the subtitle, or the edition a file names itself after. */
export function shortTitle(title: string): string {
  const [main] = title.split(/\s*[:：;；(（[【—–]|\s+-\s/u);
  return main?.trim() || title;
}

/**
 * What to call each book in running text: the short title, and the whole one
 * where another book of the library would have the same short one (the volumes
 * of a series).
 */
export function shortTitles(books: Iterable<Pick<LibraryBook, "id" | "title">>): Map<string, string> {
  const named = [...books].map(({ id, title }) => ({ id, title, short: shortTitle(title) }));
  const times = new Map<string, number>();
  for (const { short } of named) times.set(short, (times.get(short) ?? 0) + 1);
  return new Map(named.map(({ id, title, short }) => [id, times.get(short) === 1 ? short : title]));
}
