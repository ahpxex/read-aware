import type { LibraryBook } from "@/features/library/lib/library-types";
import type { RegisteredBookLabels } from "@/features/plugins/runtime";

type Provider = Pick<RegisteredBookLabels, "key" | "state" | "provide">;
type Book = { id: string; signature: string };

/** How many books a plugin is asked about at once. */
export const BOOKS_PER_QUESTION = 500;

/**
 * What a plugin could have gone by in dividing the shelf or in what it says of
 * a book: when none of it changes, it is not asked again. Anything else that a
 * plugin goes by, it follows itself and says that it has something new.
 */
export const bookSignature = (book: LibraryBook) =>
  JSON.stringify([
    book.title,
    book.author,
    book.format,
    book.readingStatus,
    book.series,
    book.seriesIndex,
    book.tags,
    book.rating,
    book.starred,
    book.collectionId,
    book.annotationCount,
  ]);

/**
 * The words plugins have for the books on the shelf. A plugin is asked about
 * each book once, again when the book changes, and about all of them when it
 * says it has something new (its state's revision) or the app's language
 * changes. The words it had stay until the new ones arrive.
 */
export function createBookWords(onFailure: (labels: string, error: unknown) => void) {
  const held = new Map<string, { version: string; asked: Map<string, string>; words: Map<string, string> }>();
  let order: string[] = [];
  let snapshot: ReadonlyMap<string, string> = new Map();
  const listeners = new Set<() => void>();
  const publish = () => {
    const joined = new Map<string, string>();
    for (const key of order)
      for (const [id, words] of held.get(key)?.words ?? []) {
        const before = joined.get(id);
        joined.set(id, before ? `${before} · ${words}` : words);
      }
    snapshot = joined;
    for (const changed of listeners) changed();
  };

  return {
    current: () => snapshot,
    subscribe(changed: () => void) {
      listeners.add(changed);
      return () => void listeners.delete(changed);
    },
    ask(providers: readonly Provider[], books: readonly Book[], locale: string) {
      const keys = providers.map(({ key }) => key);
      if (keys.join("\n") !== order.join("\n")) {
        order = keys;
        for (const key of held.keys()) if (!keys.includes(key)) held.delete(key);
        publish();
      }
      for (const { key, state, provide } of providers) {
        const version = `${state?.revision ?? 0} ${locale}`;
        const mine = held.get(key) ?? { version, asked: new Map<string, string>(), words: new Map<string, string>() };
        held.set(key, mine);
        if (mine.version !== version) {
          mine.version = version;
          mine.asked.clear();
        }
        const due = books.filter(({ id, signature }) => mine.asked.get(id) !== signature);
        for (const { id, signature } of due) mine.asked.set(id, signature);
        for (let start = 0; start < due.length; start += BOOKS_PER_QUESTION) {
          const chunk = due.slice(start, start + BOOKS_PER_QUESTION);
          void Promise.resolve()
            .then(() => provide({ bookIds: chunk.map(({ id }) => id) }))
            .then(
              (words) => {
                if (held.get(key) !== mine || mine.version !== version) return;
                for (const { id, signature } of chunk) {
                  // The book changed since: the answer to the newer question is on its way.
                  if (mine.asked.get(id) !== signature) continue;
                  if (words[id]) mine.words.set(id, words[id]);
                  else mine.words.delete(id);
                }
                publish();
              },
              (error: unknown) => onFailure(key, error),
            );
        }
      }
    },
  };
}
