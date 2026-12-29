import { useEffect, useMemo, useState } from "react";
import type { TFunction } from "i18next";
import { useAtomValue } from "jotai";
import { i18n, loadWords, useLocale, type AppLocale } from "@/i18n";
import type { Annotation } from "@/features/annotations";
import type { LibraryBook } from "@/features/library";
import { createLogger } from "@/platform/logger";
import { readerBookLanguagesAtom, readingStatsAtom } from "@/state/ui";
import { colophonFacts, colophonLocale, writeColophon, type Colophon } from "../lib/colophon";
import { getBookReadingStats } from "../lib/reading-stats";

const log = createLogger("reader");

type Words = { locale: AppLocale; t: TFunction<"colophon"> };

const wordsAtHand = (locale: AppLocale): Words | null =>
  i18n.hasResourceBundle(locale, "colophon") ? { locale, t: i18n.getFixedT(locale, "colophon") } : null;

/**
 * The colophon of `book`, in its own language; null for the moment its words
 * are still loading. `tag` is the language tag of its file, which tells
 * traditional from simplified Chinese.
 */
export function useColophon(
  book: LibraryBook,
  tag: string | null,
  finished: boolean,
  marks: readonly Annotation[],
): { colophon: Colophon; locale: AppLocale } | null {
  const app = useLocale();
  const language = useAtomValue(readerBookLanguagesAtom)[book.id];
  const stats = useAtomValue(readingStatsAtom);
  const locale = colophonLocale({ title: book.title, language, tag }, app);
  const [loaded, setLoaded] = useState<Words | null>(null);
  const words = loaded?.locale === locale ? loaded : wordsAtHand(locale);

  useEffect(() => {
    if (wordsAtHand(locale)) return;
    let current = true;
    loadWords(locale, "colophon").then(
      (t) => {
        if (current) setLoaded({ locale, t });
      },
      (error: unknown) => {
        // The app's own words are always here; the book still gets its colophon.
        log.warn("loading the words of a colophon failed", error);
        if (current) setLoaded({ locale, t: i18n.getFixedT(app, "colophon") });
      },
    );
    return () => {
      current = false;
    };
  }, [locale, app]);

  return useMemo(() => {
    if (!words) return null;
    const facts = colophonFacts(book, finished, getBookReadingStats(stats, book.id), marks);
    return { colophon: writeColophon(book, facts, words.locale, words.t), locale: words.locale };
  }, [book, finished, marks, stats, words]);
}
