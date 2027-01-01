import { useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { useToast } from "@read-aware/ui";
import type { LibraryBook } from "@/features/library";
import { actionEnabled, actionVisible, shelfFacetsAtom, type PluginShelfGroups } from "@/features/plugins/runtime";
import { describeError, useLocale, useTranslation } from "@/i18n";
import { contributionText } from "@/i18n/plugin-text";
import { createLogger } from "@/platform/logger";
import { bookSignature } from "../lib/book-words";

const log = createLogger("shelf-facet");

export type ShelfFacetAnswers = {
  /** What plugins answered, by the grouping's key. */
  groups: ReadonlyMap<string, PluginShelfGroups>;
  /** A grouping asked about is there and has not said anything yet, nor failed to. */
  pending: boolean;
};

/**
 * How the groupings named, those a plugin offers, divide the library. Each is
 * asked again when books come, go or change and when it says it has something
 * new; the shelf keeps the answer it had meanwhile. The shelf's own groupings
 * and those of a plugin that is not running are left out.
 */
export function useShelfFacets(keys: readonly string[], books: readonly LibraryBook[]): ShelfFacetAnswers {
  const offered = useAtomValue(shelfFacetsAtom);
  const wanted = keys.join("\n");
  const facets = useMemo(() => {
    const names = new Set(wanted.split("\n"));
    return offered.filter((facet) => names.has(facet.key) && actionVisible(facet) && actionEnabled(facet));
  }, [offered, wanted]);
  const chosen = facets.length > 0;
  const signature = useMemo(
    () => (chosen ? books.map((book) => `${book.id} ${bookSignature(book)}`).join("\n") : ""),
    [chosen, books],
  );
  const locale = useLocale();
  const { t } = useTranslation("shelf");
  const { toast } = useToast();
  const [answers, setAnswers] = useState<ReadonlyMap<string, PluginShelfGroups>>(() => new Map());
  // Those that failed without an earlier answer: the reader has been told of
  // each once, though it is asked again with every change of the shelf.
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const latest = useRef({ books, answers, failed, t, toast });
  latest.current = { books, answers, failed, t, toast };
  const empty = books.length === 0;

  useEffect(() => {
    const names = new Set(facets.map(({ key }) => key));
    setFailed((keys) =>
      [...keys].every((key) => names.has(key)) ? keys : new Set([...keys].filter((key) => names.has(key))),
    );
    setAnswers((known) =>
      [...known.keys()].every((key) => names.has(key)) ? known : new Map([...known].filter(([key]) => names.has(key))),
    );
    if (empty) return;
    let current = true;
    for (const facet of facets) {
      const { key } = facet;
      void Promise.resolve()
        .then(() => facet.provide({ bookIds: latest.current.books.map(({ id }) => id) }))
        .then(
          (groups) => {
            if (!current) return;
            setFailed((keys) => (keys.has(key) ? new Set([...keys].filter((other) => other !== key)) : keys));
            setAnswers((known) => new Map(known).set(key, groups));
          },
          (error: unknown) => {
            log.warn(`Shelf facet "${key}" was not answered`, error);
            const { answers: had, failed: told, t: say, toast: show } = latest.current;
            // With an earlier answer the shelf still stands as the reader asked.
            if (!current || had.has(key) || told.has(key)) return;
            setFailed((keys) => new Set(keys).add(key));
            show({
              variant: "destructive",
              title: say("groupSection.failed", { group: contributionText(facet.title) }),
              description: describeError(error).body,
            });
          },
        );
    }
    return () => {
      current = false;
    };
  }, [facets, empty, signature, locale]);

  return useMemo(() => {
    const groups = new Map(
      facets.flatMap(({ key }) => {
        const answer = answers.get(key);
        return answer ? [[key, answer] as const] : [];
      }),
    );
    return { groups, pending: !empty && facets.some(({ key }) => !groups.has(key) && !failed.has(key)) };
  }, [facets, answers, failed, empty]);
}
