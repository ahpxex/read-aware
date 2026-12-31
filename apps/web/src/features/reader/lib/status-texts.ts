import type { PluginReaderPlace, RegisteredReaderStatusItem } from "@/features/plugins/runtime";

type StatusItem = Pick<RegisteredReaderStatusItem, "key" | "state" | "provide">;
type StatusBook = Parameters<RegisteredReaderStatusItem["provide"]>[0]["book"];

/** What the placed items said, by item and page. Replaced, never changed. */
export type StatusTextsSnapshot = {
  answers: ReadonlyMap<string, string | null>;
  /** Each item's newest words, for a page whose own are still on their way. */
  latest: ReadonlyMap<string, string | null>;
};

export const NO_STATUS_TEXTS: StatusTextsSnapshot = { answers: new Map(), latest: new Map() };

/** Pages whose words are kept: the shown one, its neighbours, and a few turned back to. */
const KEPT_ANSWERS = 32;

const placeKey = (place: PluginReaderPlace) => JSON.stringify(place);
const answerKey = (item: string, place: PluginReaderPlace) => `${item}\n${placeKey(place)}`;

/** An item's words for a page; its last ones until those for this page arrive. */
export function statusText(
  { answers, latest }: StatusTextsSnapshot,
  item: string,
  place: PluginReaderPlace,
): string | null {
  const answer = answers.get(answerKey(item, place));
  return answer === undefined ? (latest.get(item) ?? null) : answer;
}

/**
 * The words plugins have for the reader's strips: each item is asked once for
 * each page, and again for every page when it says it has something new (its
 * state's revision) or the app's language changes.
 */
export function createStatusTexts(onFailure: (item: string, error: unknown) => void) {
  let snapshot = NO_STATUS_TEXTS;
  let bookId: string | null = null;
  /** The item's revision and language its kept answers were given in. */
  const versions = new Map<string, string>();
  const asked = new Set<string>();
  const listeners = new Set<() => void>();
  const publish = (next: StatusTextsSnapshot) => {
    snapshot = next;
    for (const changed of listeners) changed();
  };
  const isOf = (item: string) => (key: string) => key.startsWith(`${item}\n`);

  const forget = (item: string) => {
    for (const key of [...asked].filter(isOf(item))) asked.delete(key);
    if ([...snapshot.answers.keys()].some(isOf(item)))
      publish({ ...snapshot, answers: new Map([...snapshot.answers].filter(([key]) => !isOf(item)(key))) });
  };

  return {
    current: () => snapshot,
    subscribe(changed: () => void) {
      listeners.add(changed);
      return () => void listeners.delete(changed);
    },
    ask(book: StatusBook, items: readonly StatusItem[], places: readonly PluginReaderPlace[], locale: string) {
      if (book.id !== bookId) {
        bookId = book.id;
        versions.clear();
        asked.clear();
        if (snapshot !== NO_STATUS_TEXTS) publish(NO_STATUS_TEXTS);
      }
      for (const { key: item, state, provide } of items) {
        const version = `${state?.revision ?? 0} ${locale}`;
        if (versions.get(item) !== version) {
          versions.set(item, version);
          forget(item);
        }
        for (const place of places) {
          const key = answerKey(item, place);
          if (asked.has(key)) continue;
          asked.add(key);
          const settle = (text: string | null) => {
            // Another book, a newer revision or another language has taken over.
            if (book.id !== bookId || versions.get(item) !== version) return;
            const answers = new Map([...snapshot.answers, [key, text] as const].slice(-KEPT_ANSWERS));
            for (const old of snapshot.answers.keys()) if (!answers.has(old)) asked.delete(old);
            publish({ answers, latest: new Map([...snapshot.latest, [item, text]]) });
          };
          void Promise.resolve()
            .then(() => provide({ book, place }))
            .then(settle, (error: unknown) => {
              onFailure(item, error);
              settle(null);
            });
        }
      }
    },
  };
}
