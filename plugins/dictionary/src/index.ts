/**
 * Dictionary: ReadAware's first-party dictionary plugin.
 *
 * The plugin owns saved words and agent tools while the host owns every visual
 * component. This source is bundled to one dependency-free ES module for the
 * same runtime path used by third-party plugins.
 */
import type { PluginModule } from "@read-aware/plugin-types";
import { registerAgentTools } from "./agent-tools";
import { bookWordsView } from "./book-words";
import { passageOf } from "./format";
import { glanceView, wantsGlance } from "./glance";
import { liveEntryView } from "./live-entry";
import { registerPageTranslation } from "./page-translation";
import { registerPageWords } from "./page-words";
import { passageView } from "./passage-view";
import { COMMAND_KEYWORDS, localized, tr } from "./strings";
import { assertPluginCapabilities } from "./types";
import { notebookView, wordDetailView } from "./views";
import { registerWordSearch } from "./word-search";
import { saveWord, selectedWord } from "./words";

const plugin: PluginModule = {
  activate(ctx) {
    assertPluginCapabilities(ctx);

    ctx.contributions.selectionActions.register({
      id: "lookup-save",
      title: localized("lookUp"),
      icon: "book-bookmark",
      passage: { title: localized("translate"), icon: "translate" },
      role: "lookup",
      presentation: "dialog",
      // Opens once the entry has its gist and fills in the rest as it is written.
      run: (input) => {
        if (input.extent === "passage") return passageView(ctx, input);
        const { term, context } = selectedWord(input);
        return liveEntryView(ctx, {
          job: (onProgress) =>
            saveWord(
              ctx,
              {
                text: input.text,
                source: "selection",
                context,
                bookId: input.book.id,
                bookTitle: input.book.title,
                range: input.range ?? undefined,
              },
              onProgress,
            ),
          term,
          passage: passageOf(term, context),
          bookTitle: input.book.title,
          savedView: (doc) => wordDetailView(ctx, doc),
          savedToast: tr(ctx.locale, "savedToast", { term }),
        });
      },
      glance: (input) => (wantsGlance(ctx) ? glanceView(ctx, input) : null),
    });

    ctx.contributions.headerActions.register({
      // Kept stable so existing pinned-layout preferences continue to resolve.
      id: "vocabulary",
      title: localized("dictionary"),
      icon: "book-bookmark",
      surface: "shelf",
      presentation: "page",
      view: () => notebookView(ctx),
    });

    ctx.contributions.headerActions.register({
      id: "book-words",
      title: localized("wordsPanel"),
      icon: "book-bookmark",
      surface: "reader",
      presentation: "panel",
      view: ({ book }) => {
        if (!book) throw new Error("The words panel needs an open book");
        return bookWordsView(ctx, book);
      },
    });

    registerPageTranslation(ctx);
    registerPageWords(ctx);

    ctx.contributions.commands.register({
      id: "open",
      title: localized("openSavedWords"),
      icon: "book-bookmark",
      keywords: COMMAND_KEYWORDS,
      run: async () => ({ view: await notebookView(ctx) }),
    });

    registerWordSearch(ctx);
    registerAgentTools(ctx);
  },
};

export default plugin;
