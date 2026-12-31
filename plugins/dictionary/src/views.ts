import type {
  PluginAction,
  PluginDetailView,
  PluginDocument,
  PluginListView,
  PluginMetadataItem,
  PluginSelectControl,
  PluginView,
  PluginViewResult,
} from "@read-aware/plugin-types";
import { exportSavedWords } from "./export";
import { definitionOf, formatDate, passageOf } from "./format";
import { isTargetLanguage, LANGUAGE_VALUE_BY_NAME, languageOptions, type TargetLanguage } from "./languages";
import { liveEntryView } from "./live-entry";
import { getTargetLanguage } from "./lookup";
import { tr } from "./strings";
import type { DictionaryContext, SavedWord } from "./types";
import { changeWordLanguage, wordCollection, WORDS_COLLECTION } from "./words";

function wordDetail(
  locale: string,
  word: SavedWord,
  targetLanguage: TargetLanguage,
  onLanguageChange: PluginSelectControl["onChange"],
  onRemove: PluginAction["run"],
  onPlace?: PluginAction["run"],
): PluginDetailView {
  const metadata: PluginMetadataItem[] = [
    ...(word.bookTitle
      ? [{ kind: "label" as const, label: tr(locale, "book"), value: word.bookTitle, icon: "book-open" }]
      : []),
    ...(formatDate(word.addedAt, locale)
      ? [
          {
            kind: "label" as const,
            label: tr(locale, "added"),
            value: formatDate(word.addedAt, locale),
            icon: "calendar",
          },
        ]
      : []),
  ];
  const passage = passageOf(word.term, word.context);

  return {
    kind: "detail",
    content: [
      { kind: "dictionary", entry: word.entry },
      ...(passage ? [{ kind: "quote" as const, text: passage, caption: word.bookTitle }] : []),
    ],
    metadata,
    controls: [
      {
        kind: "select",
        id: "target-language",
        label: tr(locale, "targetLanguage"),
        value: targetLanguage,
        icon: "translate",
        options: languageOptions(locale),
        onChange: onLanguageChange,
      },
    ],
    actions: [
      ...(onPlace
        ? [
            {
              id: "place",
              label: tr(locale, "showInBook"),
              icon: "book-open",
              variant: "outline" as const,
              run: onPlace,
            },
          ]
        : []),
      {
        id: "remove",
        label: tr(locale, "deleteWord"),
        icon: "trash",
        variant: "danger",
        run: onRemove,
      },
    ],
  };
}

/** What an entry offers where it opens in place of the list, beside the book it was read in. */
export type WordDetailPlace = {
  /** Goes to the words in the open book. */
  place?: PluginAction["run"];
  /** What follows a deletion, instead of closing what the entry stands in. */
  afterRemoval?: () => Promise<NonNullable<PluginViewResult>>;
};

export function wordDetailView(
  ctx: DictionaryContext,
  doc: PluginDocument<SavedWord>,
  { place, afterRemoval }: WordDetailPlace = {},
): PluginDetailView {
  const word = doc.data;
  const inferredLanguage = word.targetLanguage ?? LANGUAGE_VALUE_BY_NAME[word.language] ?? getTargetLanguage(ctx);
  const targetLanguage = isTargetLanguage(inferredLanguage) ? inferredLanguage : getTargetLanguage(ctx);

  return wordDetail(
    ctx.locale,
    word,
    targetLanguage,
    async (nextLanguage): Promise<PluginViewResult> => {
      if (!isTargetLanguage(nextLanguage)) {
        throw new Error(`Unsupported target language: ${String(nextLanguage)}`);
      }
      if (nextLanguage === word.targetLanguage) return undefined;
      const { view } = await liveEntryView(ctx, {
        job: (onProgress) => changeWordLanguage(ctx, doc, nextLanguage, onProgress),
        term: word.term,
        passage: passageOf(word.term, word.context),
        bookTitle: word.bookTitle,
        savedView: (nextDoc) => wordDetailView(ctx, nextDoc, { place, afterRemoval }),
      });
      return { view, navigation: "replace" };
    },
    async () => {
      await wordCollection(ctx).delete(doc.id);
      const next = afterRemoval ? await afterRemoval() : { close: true };
      return { ...next, toast: tr(ctx.locale, "deletedToast", { term: word.term }) };
    },
    place,
  );
}

/** The saved words, kept up with those another device saves while the list is open. */
export async function notebookView(ctx: DictionaryContext): Promise<PluginListView & Pick<PluginView, "live">> {
  return {
    ...(await notebookList(ctx)),
    live: {
      subscribe(channel) {
        let revision = 0;
        // One row is enough to hear of every write: the page's cursor follows the whole collection.
        return ctx.services.storage.observeDocuments(
          { collection: WORDS_COLLECTION, kind: "page", filter: { limit: 1 } },
          async (change) => {
            if (change.status === "error") {
              console.warn("Dictionary: the saved words could not be read again", change.errorCode);
              return;
            }
            await ctx.services.ui.publishView(channel, { revision: ++revision, view: await notebookList(ctx) });
          },
        );
      },
    },
  };
}

async function notebookList(ctx: DictionaryContext): Promise<PluginListView> {
  const saved = await wordCollection(ctx).list<SavedWord>();
  return {
    kind: "list",
    emptyText: tr(ctx.locale, "emptyNotebook", { action: tr(ctx.locale, "lookUp") }),
    searchable: true,
    searchPlaceholder: tr(ctx.locale, "searchSavedWords"),
    timeline: true,
    actions: saved.length
      ? [
          {
            id: "export",
            label: tr(ctx.locale, "export"),
            icon: "export",
            run: () => exportSavedWords(ctx, saved),
          },
        ]
      : [],
    items: saved.map((doc) => ({
      id: doc.id,
      title: doc.data.term,
      subtitle: definitionOf(doc.data.entry),
      timestamp: doc.data.addedAt,
      icon: "book-bookmark",
      keywords: [doc.data.language, doc.data.bookTitle, doc.data.context].filter((value): value is string =>
        Boolean(value),
      ),
      accessories: doc.data.bookTitle ? [{ kind: "text", text: doc.data.bookTitle }] : undefined,
      presentation: "dialog",
      onSelect: () => ({ view: wordDetailView(ctx, doc) }),
    })),
  };
}
