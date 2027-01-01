import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { useAtomValue } from "jotai";
import type { LibraryBook } from "@/features/library";
import {
  actionEnabled,
  actionVisible,
  bookLabelsAtom,
  installedPluginsAtom,
  type RegisteredBookLabels,
} from "@/features/plugins/runtime";
import { useLocale } from "@/i18n";
import { createLogger } from "@/platform/logger";
import { usePage } from "@/state/page";
import { shelfScope } from "../state/shelf-scope";
import type { TopNav } from "@/state/ui";
import { bookSignature, createBookWords } from "../lib/book-words";

const log = createLogger("shelf-book-labels");

/** What plugins can say under the books, and whether each does: what the
 *  reader installed speaks unless told not to, what came with the app when asked. */
export function useBookLabelChoices(page: TopNav): { labels: RegisteredBookLabels; shown: boolean }[] {
  const registered = useAtomValue(bookLabelsAtom);
  const plugins = useAtomValue(installedPluginsAtom);
  const { labels: choices } = useAtomValue(shelfScope(page).view);
  return useMemo(() => {
    const builtin = new Set(plugins.filter((plugin) => plugin.builtin).map(({ manifest }) => manifest.id));
    return registered
      .filter((labels) => actionVisible(labels) && actionEnabled(labels))
      .map((labels) => ({ labels, shown: choices?.[labels.key] ?? !builtin.has(labels.pluginId) }));
  }, [registered, plugins, choices]);
}

/** The words under each book, by book id; null when nothing speaks there and the shelf keeps no line for it. */
export function useBookWords(books: readonly LibraryBook[]): ReadonlyMap<string, string> | null {
  const choices = useBookLabelChoices(usePage());
  const providers = useMemo(() => choices.flatMap(({ labels, shown }) => (shown ? [labels] : [])), [choices]);
  const [words] = useState(() =>
    createBookWords((key, error) => log.warn(`Book labels "${key}" were not answered`, error)),
  );
  const snapshot = useSyncExternalStore(words.subscribe, words.current);
  const locale = useLocale();
  useEffect(() => {
    words.ask(
      providers,
      providers.length ? books.map((book) => ({ id: book.id, signature: bookSignature(book) })) : [],
      locale,
    );
  }, [words, providers, books, locale]);
  return providers.length ? snapshot : null;
}
