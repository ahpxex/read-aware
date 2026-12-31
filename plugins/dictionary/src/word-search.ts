/** The saved words in the app's own search, each opening its entry. */
import type { PluginSearchResult } from "@read-aware/plugin-types";
import { definitionOf, foldCase } from "./format";
import { localized, tr } from "./strings";
import type { DictionaryPluginContext, SavedWord } from "./types";
import { wordDetailView } from "./views";
import { wordCollection } from "./words";

export function registerWordSearch(ctx: DictionaryPluginContext): void {
  ctx.contributions.searchSources.register({
    id: "words",
    title: localized("savedWords"),
    icon: "book-bookmark",
    search: ({ query, limit }) => searchWords(ctx, query, limit),
    open: async ({ id }) => {
      const doc = await wordCollection(ctx).get<SavedWord>(id);
      // Deleted since it was found, on this device or another.
      if (!doc) return { toast: tr(ctx.locale, "wordGone") };
      return { view: wordDetailView(ctx, doc) };
    },
  });
}

/** Words that begin with what was typed, then those that hold it, then those whose meaning does. */
export async function searchWords(
  ctx: DictionaryPluginContext,
  query: string,
  limit: number,
): Promise<PluginSearchResult[]> {
  const needle = foldCase(query.trim());
  if (!needle) return [];
  const rank = (term: string, definition: string): number => {
    const at = foldCase(term).indexOf(needle);
    if (at === 0) return 0;
    if (at > 0) return 1;
    return foldCase(definition).includes(needle) ? 2 : -1;
  };
  const saved = await wordCollection(ctx).list<SavedWord>();
  return saved
    .map(({ id, data }) => {
      const definition = definitionOf(data.entry);
      return { rank: rank(data.term, definition), result: { id, title: data.term, detail: definition } };
    })
    .filter((found) => found.rank >= 0)
    .sort((a, b) => a.rank - b.rank)
    .slice(0, limit)
    .map((found) => found.result);
}
