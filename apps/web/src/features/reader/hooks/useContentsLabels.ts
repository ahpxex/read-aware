import { useEffect, useMemo, useState } from "react";
import { useAtomValue } from "jotai";
import { useLocale } from "@/i18n";
import { actionEnabled, actionVisible, contentsLabelsAtom } from "@/features/plugins/runtime";
import { createLogger } from "@/platform/logger";
import { joinContentsLabels, pluginContentsEntries } from "../lib/contents-labels";
import type { TocEntry } from "../lib/reader-types";

const log = createLogger("reader-contents-labels");

/** What a plugin said, and of which contents. */
type Answer = { entries: readonly TocEntry[]; words: Record<string, string> };

/**
 * What plugins say beside the entries of a book's contents, by entry id. They
 * are asked when the contents are first shown, and again when the contents,
 * the app's language or a plugin's own state change; the words it had stay
 * until the new ones arrive.
 */
export function useContentsLabels(
  book: { id: string; title: string; author?: string },
  entries: readonly TocEntry[],
  shown: boolean,
): ReadonlyMap<string, string> {
  const registered = useAtomValue(contentsLabelsAtom);
  const providers = useMemo(
    () => registered.filter((labels) => actionVisible(labels) && actionEnabled(labels)),
    [registered],
  );
  const locale = useLocale();
  const [answers, setAnswers] = useState<ReadonlyMap<string, Answer>>(new Map());
  const { id, title, author } = book;

  useEffect(() => {
    if (!shown || !entries.length) return;
    let current = true;
    const input = { book: { id, title, ...(author ? { author } : {}) }, entries: pluginContentsEntries(entries) };
    for (const { key, provide } of providers)
      void Promise.resolve()
        .then(() => provide(input))
        .then(
          (words) => {
            if (current) setAnswers((had) => new Map(had).set(key, { entries, words }));
          },
          (error: unknown) => log.warn(`Contents labels "${key}" were not answered`, error),
        );
    return () => {
      current = false;
    };
    // The language is in what the plugins answer, not in what they are asked.
  }, [providers, entries, shown, id, title, author, locale]);

  return useMemo(
    () =>
      joinContentsLabels(
        providers.flatMap(({ key }) => {
          const answer = answers.get(key);
          return answer?.entries === entries ? [answer.words] : [];
        }),
      ),
    [providers, answers, entries],
  );
}
