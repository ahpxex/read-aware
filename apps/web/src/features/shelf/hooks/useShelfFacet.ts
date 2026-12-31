import { useEffect, useMemo, useRef, useState } from "react";
import { useAtomValue } from "jotai";
import { useToast } from "@read-aware/ui";
import type { LibraryBook } from "@/features/library/lib/library-types";
import { actionEnabled, actionVisible, shelfFacetsAtom, type PluginShelfGroups } from "@/features/plugins/runtime";
import { describeError, useLocale, useTranslation } from "@/i18n";
import { contributionText } from "@/i18n/plugin-text";
import { createLogger } from "@/platform/logger";
import { bookSignature } from "../lib/book-words";
import type { ShelfGroup } from "../lib/shelf-view";

const log = createLogger("shelf-facet");

/**
 * How the chosen grouping, when a plugin offers it, divides the library; null
 * for the shelf's own groupings and until the plugin has answered. It is asked
 * again when books come, go or change and when it says it has something new;
 * the shelf keeps the answer it had meanwhile.
 */
export function useShelfFacet(group: ShelfGroup, books: readonly LibraryBook[]): PluginShelfGroups | null {
  const facets = useAtomValue(shelfFacetsAtom);
  const facet = facets.find((offered) => offered.key === group && actionVisible(offered) && actionEnabled(offered));
  const chosen = facet !== undefined;
  const signature = useMemo(
    () => (chosen ? books.map((book) => `${book.id} ${bookSignature(book)}`).join("\n") : ""),
    [chosen, books],
  );
  const locale = useLocale();
  const { t } = useTranslation("shelf");
  const { toast } = useToast();
  const [answer, setAnswer] = useState<{ key: string; groups: PluginShelfGroups } | null>(null);
  const latest = useRef({ books, answer, t, toast });
  latest.current = { books, answer, t, toast };

  // The grouping whose failure the reader has been told of: it is asked again with every change of the shelf.
  const told = useRef<string | null>(null);
  const empty = books.length === 0;

  useEffect(() => {
    if (!facet) {
      told.current = null;
      return;
    }
    if (empty) return;
    let current = true;
    void Promise.resolve()
      .then(() => facet.provide({ bookIds: latest.current.books.map(({ id }) => id) }))
      .then(
        (groups) => {
          if (!current) return;
          told.current = null;
          setAnswer({ key: facet.key, groups });
        },
        (error: unknown) => {
          log.warn(`Shelf facet "${facet.key}" was not answered`, error);
          const { answer: had, t: say, toast: show } = latest.current;
          // With an earlier answer the shelf still stands as the reader asked.
          if (!current || had?.key === facet.key || told.current === facet.key) return;
          told.current = facet.key;
          show({
            variant: "destructive",
            title: say("groupSection.failed", { group: contributionText(facet.title) }),
            description: describeError(error).body,
          });
        },
      );
    return () => {
      current = false;
    };
  }, [facet, empty, signature, locale]);

  return facet && answer?.key === facet.key ? answer.groups : null;
}
