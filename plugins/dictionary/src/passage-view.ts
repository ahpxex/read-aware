/**
 * A sentence or more that the reader selected: its translation beside it, and
 * the original's words to look up, each in a card next to the word.
 */
import type {
  PluginBlock,
  PluginDetailView,
  PluginPickedWords,
  PluginView,
  PluginViewContent,
  PluginViewResult,
} from "@read-aware/plugin-types";
import { LANGUAGE_VALUE_BY_NAME, isTargetLanguage, languageOptions } from "./languages";
import { failureBlocks, liveEntryView } from "./live-entry";
import { liveView } from "./live-view";
import { getTargetLanguage, resolveLanguageName, saveTargetLanguage } from "./lookup";
import { sentencesOf } from "./sentences";
import { tr } from "./strings";
import { translatePassage, type Translated } from "./translate";
import type { DictionaryContext } from "./types";
import { savedTermOf, saveWord } from "./words";

/** Set once the reader has taken a word out of an original: they know how. */
const PICKED_KEY = "pickedWord";
/** A failure this soon (AI is not set up) is the pending dialog's to show, with its way to the settings. */
const EARLY_MS = 250;

export type Passage = {
  text: string;
  context?: string;
  book: { id: string; title: string };
};

type State =
  { phase: "writing" | "done"; translated: Translated } | { phase: "failed"; translated: Translated; error: unknown };

/** The entry of words taken out of a passage, in the card beside them: the passage itself is in sight. */
export async function pickedWordsView(
  ctx: DictionaryContext,
  words: PluginPickedWords,
  book: Passage["book"],
): Promise<PluginViewResult> {
  if (words.extent === "passage") return passageView(ctx, { text: words.text, context: words.context, book });
  const term = savedTermOf(words.text);
  return liveEntryView(ctx, {
    job: (onProgress) =>
      saveWord(
        ctx,
        { text: words.text, source: "selection", context: words.context, bookId: book.id, bookTitle: book.title },
        onProgress,
      ),
    term,
    savedView: (doc): PluginDetailView => ({
      kind: "detail",
      content: [{ kind: "dictionary", entry: doc.data.entry }],
    }),
    savedToast: tr(ctx.locale, "savedToast", { term }),
  });
}

export async function passageView(
  ctx: DictionaryContext,
  passage: Passage,
  /** What an attempt that failed had translated. */
  earlier: Translated = [],
): Promise<{ view: PluginView }> {
  const sentences = sentencesOf(passage.text);
  const language = getTargetLanguage(ctx);
  const stop = new AbortController();
  // Settled when the view opens: a line that went away at the first pick would move the text under the pointer.
  const hint = !ctx.services.storage.get(PICKED_KEY);
  let state: State = { phase: "writing", translated: earlier };

  const onPick = (words: PluginPickedWords) => {
    if (!ctx.services.storage.get(PICKED_KEY)) {
      void ctx.services.storage.set(PICKED_KEY, true).catch((error: unknown) => {
        // Only the hint: it shows once more.
        console.warn("Dictionary: could not remember that a word was picked", error);
      });
    }
    return pickedWordsView(ctx, words, passage.book);
  };
  const again = async (translated: Translated = []) => ({
    ...(await passageView(ctx, passage, translated)),
    navigation: "replace" as const,
  });

  const render = (): PluginViewContent => {
    const content: PluginBlock[] = [
      {
        kind: "parallelText",
        parts: sentences.map((source, index) => ({ source, target: state.translated[index] })),
        targetLanguage: LANGUAGE_VALUE_BY_NAME[resolveLanguageName(ctx, language)],
        pending: state.phase === "writing",
        pick: { label: tr(ctx.locale, "lookUp"), onPick },
      },
    ];
    if (state.phase === "failed") {
      const { error, translated } = state;
      content.push(...failureBlocks(ctx, error, () => again(translated)));
    } else if (hint) {
      content.push({ kind: "text", text: tr(ctx.locale, "pickHint"), variant: "caption", tone: "subtle" });
    }
    return {
      kind: "detail",
      content,
      metadata: [{ kind: "label", label: tr(ctx.locale, "book"), value: passage.book.title, icon: "book-open" }],
      controls: [
        {
          kind: "select",
          id: "target-language",
          label: tr(ctx.locale, "targetLanguage"),
          value: language,
          icon: "translate",
          options: languageOptions(ctx.locale),
          onChange: async (next) => {
            if (!isTargetLanguage(next)) throw new Error(`Unsupported target language: ${String(next)}`);
            await saveTargetLanguage(ctx, next);
            return again();
          },
        },
      ],
    };
  };
  const { live, changed } = liveView(ctx, render);

  let early: ReturnType<typeof setTimeout> | undefined;
  await new Promise<void>((open) => {
    early = setTimeout(open, EARLY_MS);
    const set = (next: State) => {
      state = next;
      changed();
      open();
    };
    void translatePassage(
      ctx,
      {
        sentences,
        context: passage.context,
        bookTitle: passage.book.title,
        language,
        translated: earlier,
        signal: stop.signal,
      },
      (translated) => {
        if (!stop.signal.aborted) set({ phase: "writing", translated });
      },
    ).then(
      (translated) => set({ phase: "done", translated }),
      (error: unknown) => {
        if (stop.signal.aborted) return;
        console.warn("Dictionary: the translation failed", error);
        set({ phase: "failed", translated: state.translated, error });
      },
    );
  });
  clearTimeout(early);
  const first = state as State;
  if (first.phase === "failed" && !first.translated.some(Boolean)) throw first.error;
  return {
    view: {
      ...render(),
      // Pairs stand side by side where there are several; one is read top to bottom.
      size: sentences.length > 1 ? "wide" : "standard",
      live,
      // Nobody is waiting for the rest.
      onClose: () => stop.abort(),
    },
  };
}
