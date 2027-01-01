/**
 * What the dictionary says of selected words by itself, in the card beside
 * them, once the reader has turned that on in the plugin's settings (selectionActions `glance`): what a word
 * means here, or the translation of a sentence. It keeps nothing; the entry it
 * has written is there for "Look up", which saves the word. What is still being
 * written when the selection goes is given up.
 */
import type {
  PluginBlock,
  PluginDictionaryEntry,
  PluginView,
  PluginViewContent,
  SelectionActionInput,
} from "@read-aware/plugin-types";
import { definitionOf } from "./format";
import { LANGUAGE_VALUE_BY_NAME } from "./languages";
import { EARLY_MS, failureBlocks } from "./live-entry";
import { growingView } from "./live-view";
import { getTargetLanguage, lookUpTerm, resolveLanguageName } from "./lookup";
import { isAlreadyIn } from "./page-translation";
import { sentencesOf } from "./sentences";
import { tr } from "./strings";
import { translatePassage, type Translated } from "./translate";
import type { DictionaryContext } from "./types";
import { selectedWord } from "./words";

/** A page or so. More than this was not selected to be read in a small card. */
const MOST_CHARACTERS = 1_800;

/** The reader's own switch for it (manifest `settings`); nothing is stored until it is used. */
export function wantsGlance(ctx: DictionaryContext): boolean {
  return ctx.services.storage.get<{ glance?: unknown }>("settings")?.glance === true;
}

type Writing = {
  /** Shown until there is something to read. */
  waiting: PluginBlock[];
  write: (onProgress: (blocks: PluginBlock[]) => void, signal: AbortSignal) => Promise<PluginBlock[]>;
};

export async function glanceView(ctx: DictionaryContext, input: SelectionActionInput): Promise<PluginView | null> {
  const writing = input.extent === "passage" ? passage(ctx, input) : word(ctx, input);
  return writing && follow(ctx, writing);
}

const moment = (ctx: DictionaryContext): PluginBlock => ({
  kind: "text",
  text: tr(ctx.locale, "oneMoment"),
  variant: "caption",
  tone: "subtle",
});

function word(ctx: DictionaryContext, input: SelectionActionInput): Writing {
  const { term, context } = selectedWord(input);
  const shown = (entry: PluginDictionaryEntry): PluginBlock[] => [
    {
      kind: "dictionary",
      entry: { headword: entry.headword, pronunciation: entry.pronunciation, gist: definitionOf(entry), senses: [] },
    },
  ];
  return {
    waiting: [{ kind: "dictionary", entry: { headword: term, senses: [] } }, moment(ctx)],
    write: async (onProgress, signal) => {
      const { entry } = await lookUpTerm(
        ctx,
        { term, source: "selection", context, bookTitle: input.book.title, signal },
        (written) => onProgress(shown(written)),
      );
      return shown(entry);
    },
  };
}

function passage(ctx: DictionaryContext, input: SelectionActionInput): Writing | null {
  const language = getTargetLanguage(ctx);
  const target = LANGUAGE_VALUE_BY_NAME[resolveLanguageName(ctx, language)] ?? "en";
  // The assistant answers in the reader's own language, and says so nowhere.
  if (input.source === "conversation" || input.text.length > MOST_CHARACTERS) return null;
  if (isAlreadyIn(target, input.text, input.language)) return null;
  const between = /^(zh|ja)/.test(target) ? "" : " ";
  const shown = (translated: Translated): PluginBlock[] => [
    { kind: "text", text: translated.filter(Boolean).join(between) },
  ];
  return {
    waiting: [moment(ctx)],
    write: async (onProgress, signal) =>
      shown(
        await translatePassage(
          ctx,
          {
            sentences: sentencesOf(input.text),
            context: input.context,
            bookTitle: input.book.title,
            language,
            signal,
          },
          (translated) => onProgress(shown(translated)),
        ),
      ),
  };
}

/** The view of something being written: it opens on what there is and grows with the rest. */
async function follow(ctx: DictionaryContext, writing: Writing): Promise<PluginView> {
  const stop = new AbortController();
  let blocks: PluginBlock[] | undefined;
  let failure: { error: unknown } | undefined;
  const render = (): PluginViewContent => ({
    kind: "blocks",
    blocks: failure
      ? [
          ...(blocks ?? []),
          ...failureBlocks(ctx, failure.error, async () => ({
            view: await follow(ctx, writing),
            navigation: "replace" as const,
          })),
        ]
      : (blocks ?? writing.waiting),
  });
  const { view, changed } = growingView(ctx, render);

  let early: ReturnType<typeof setTimeout> | undefined;
  await new Promise<void>((readable) => {
    early = setTimeout(readable, EARLY_MS);
    const show = (next: PluginBlock[]) => {
      if (stop.signal.aborted) return;
      blocks = next;
      changed();
      readable();
    };
    writing.write(show, stop.signal).then(show, (error: unknown) => {
      if (stop.signal.aborted) return;
      console.warn("Dictionary: nothing could be said of the selection", error);
      failure = { error };
      changed();
      readable();
    });
  });
  clearTimeout(early);
  const failed = failure as { error: unknown } | undefined;
  if (failed && !blocks) throw failed.error;
  return { ...(await view()), onClose: () => stop.abort() };
}
