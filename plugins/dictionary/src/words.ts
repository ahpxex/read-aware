import type {
  PluginDisposable,
  PluginDocument,
  PluginDocumentCollection,
  SelectionActionInput,
} from "@read-aware/plugin-types";
import { idFor, passageOf } from "./format";
import { isTargetLanguage, type TargetLanguage } from "./languages";
import { getTargetLanguage, lookUpTerm, saveTargetLanguage, type EntryProgress } from "./lookup";
import type { DictionaryContext, SavedWord, SaveWordInput } from "./types";

/** The reader's saved words, which follow them to every device (`syncedCollections`). */
export const WORDS_COLLECTION = "words";

export function wordCollection(ctx: DictionaryContext): PluginDocumentCollection {
  return ctx.services.storage.collection(WORDS_COLLECTION);
}

/** Hears of every word saved, changed or deleted, on this device or another. */
export function observeSavedWords(ctx: DictionaryContext, changed: () => unknown): PluginDisposable {
  return ctx.services.storage.observeDocuments(
    // One row is enough to hear of every write: the page's cursor follows the whole collection.
    { collection: WORDS_COLLECTION, kind: "page", filter: { limit: 1 } },
    (change) => {
      if (change.status !== "error") return changed();
      console.warn("Dictionary: the saved words could not be read again", change.errorCode);
    },
  );
}

/** The term a saved word keeps for `text`. */
export function savedTermOf(text: string): string {
  return text.trim().slice(0, 60);
}

/** A selected word as every lookup of it asks for it, so that they share one entry. */
export function selectedWord(input: Pick<SelectionActionInput, "text" | "context">): { term: string; context: string } {
  return { term: savedTermOf(input.text), context: input.context ?? input.text.trim().slice(0, 300) };
}

/** Looks the word up (`onProgress` sees the entry as it is written) and saves the finished entry. */
export async function saveWord(
  ctx: DictionaryContext,
  input: SaveWordInput,
  onProgress?: EntryProgress,
): Promise<PluginDocument<SavedWord>> {
  const term = savedTermOf(input.text);
  const targetLanguage = input.language ?? getTargetLanguage(ctx);
  const { language, entry } = await lookUpTerm(
    ctx,
    {
      term,
      source: input.source,
      context: input.context,
      bookTitle: input.bookTitle,
      language: targetLanguage,
    },
    onProgress,
  );
  const passage = passageOf(term, input.context);
  const id = idFor(term, language);

  await wordCollection(ctx).put(
    id,
    {
      term,
      source: input.source ?? "provided",
      language,
      targetLanguage,
      entry,
      context: passage,
      bookTitle: input.bookTitle,
      ...(input.range ? { range: input.range } : {}),
      addedAt: new Date().toISOString(),
    } satisfies SavedWord,
    { bookId: input.bookId },
  );

  const saved = await wordCollection(ctx).get<SavedWord>(id);
  if (!saved) throw new Error(`Could not load saved word “${term}”`);
  return saved;
}

/** Rewrites a saved word's entry in another language; `onProgress` sees it as it is written. */
export async function changeWordLanguage(
  ctx: DictionaryContext,
  doc: PluginDocument<SavedWord>,
  targetLanguage: TargetLanguage,
  onProgress?: EntryProgress,
): Promise<PluginDocument<SavedWord>> {
  if (!isTargetLanguage(targetLanguage)) {
    throw new Error(`Unsupported target language: ${String(targetLanguage)}`);
  }

  const word = doc.data;
  const { language, entry } = await lookUpTerm(
    ctx,
    {
      term: word.term,
      source: word.source ?? "selection",
      context: word.context,
      bookTitle: word.bookTitle,
      language: targetLanguage,
    },
    onProgress,
  );
  const nextData: SavedWord = { ...word, language, targetLanguage, entry };
  const nextId = idFor(word.term, language);

  await wordCollection(ctx).put(nextId, nextData, {
    bookId: doc.bookId,
    anchor: doc.anchor,
  });
  if (nextId !== doc.id) await wordCollection(ctx).delete(doc.id);
  await saveTargetLanguage(ctx, targetLanguage);

  return {
    ...doc,
    id: nextId,
    data: nextData,
    updatedAt: new Date().toISOString(),
  };
}
