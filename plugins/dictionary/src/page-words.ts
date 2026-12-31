/**
 * What the reader's saved words mean, at the places where the open book has
 * them: a few words each, over the word or beside its paragraph.
 */
import type { PluginDocument, PluginPageNote, PluginPageRequest } from "@read-aware/plugin-types";
import { placeIn } from "./book-words";
import { definitionOf, foldCase } from "./format";
import { LANGUAGE_VALUE_BY_NAME } from "./languages";
import { LOOKUP_MODEL } from "./lookup";
import { pageRevision } from "./page-revision";
import { localized } from "./strings";
import { parseTranslation } from "./translate";
import type { DictionaryPluginContext, SavedWord } from "./types";
import { wordCollection, WORDS_COLLECTION } from "./words";

const GLOSSES_COLLECTION = "glosses";
const REQUEST_TIMEOUT_MS = 40_000;

type Word = PluginDocument<SavedWord>;
type Gloss = { definition: string; gloss: string };

/** The beginning of a definition, as far as it makes sense alone. */
export function shortened(definition: string): string {
  const plain = definition.replace(/^\s*[(（][^)）]*[)）]\s*/, "");
  return (/^[^,;:.，；：。、—(（]+/u.exec(plain)?.[0] ?? plain).trim();
}

/** Case-folded for comparing, with every character still in its place. */
function folded(text: string): string {
  const all = foldCase(text);
  return all.length === text.length ? all : text;
}

/** The saved words a paragraph has, each where it first stands. */
export function wordsIn(text: string, words: readonly Word[]): { word: Word; start: number; end: number }[] {
  const page = folded(text);
  const found = words.flatMap((word) => {
    for (const form of new Set([word.data.term, word.data.entry.headword ?? ""])) {
      const term = foldCase(form).replace(/\s+/g, " ").trim();
      const start = placeIn(page, term);
      if (start !== -1) return [{ word, start, end: start + term.length }];
    }
    return [];
  });
  // Of words within one another the longer one is meant: "black hole" before "black".
  found.sort((a, b) => a.start - b.start || b.end - a.end);
  let end = 0;
  return found.filter((place) => {
    if (place.start < end) return false;
    end = place.end;
    return true;
  });
}

export function registerPageWords(ctx: DictionaryPluginContext): void {
  const glosses = ctx.services.storage.collection(GLOSSES_COLLECTION);
  let words: Promise<Word[]> | undefined;
  const savedWords = () => {
    if (!words) {
      const reading = wordCollection(ctx).list<SavedWord>();
      words = reading;
      // A failed read is not remembered: the next page asks again.
      reading.catch(() => {
        if (words === reading) words = undefined;
      });
    }
    return words;
  };

  const registration = ctx.contributions.pageContents.register({
    id: "words",
    title: localized("pageWords"),
    icon: "book-bookmark",
    placements: ["above", "margin", "below"],
    provide,
  });
  const askAnew = pageRevision(registration);
  let first = true;
  ctx.services.storage.observeDocuments(
    // One row is enough to hear of every write: the page's cursor follows the whole collection.
    { collection: WORDS_COLLECTION, kind: "page", filter: { limit: 1 } },
    (change) => {
      if (change.status === "error") {
        console.warn("Dictionary: the saved words could not be read again", change.errorCode);
        return;
      }
      words = undefined;
      // The first answer is what is there already.
      if (!first) askAnew();
      first = false;
    },
  );

  async function provide({ passages }: PluginPageRequest): Promise<Record<string, PluginPageNote>> {
    const saved = await savedWords();
    if (!saved.length) return {};
    const found = passages.map((passage) => ({ passage, places: wordsIn(passage.text, saved) }));
    const short = await glossesOf([...new Set(found.flatMap(({ places }) => places.map(({ word }) => word)))]);
    const notes: Record<string, PluginPageNote> = {};
    for (const { passage, places } of found) {
      const shown = places.flatMap(({ word, start, end }) => {
        const text = short.get(word.id);
        return text ? [{ start, end, text }] : [];
      });
      if (!shown.length) continue;
      const language = LANGUAGE_VALUE_BY_NAME[places[0]!.word.data.language];
      notes[passage.id] = { kind: "words", words: shown, ...(language ? { language } : {}) };
    }
    return notes;
  }

  /** Each word in two or three others: asked for once, all that are missing together, and kept. */
  async function glossesOf(wanted: readonly Word[]): Promise<Map<string, string>> {
    const short = new Map<string, string>();
    const missing: Word[] = [];
    await Promise.all(
      wanted.map(async (word) => {
        const kept = (await glosses.get<Gloss>(word.id))?.data;
        if (kept?.gloss && kept.definition === definitionOf(word.data.entry)) short.set(word.id, kept.gloss);
        else missing.push(word);
      }),
    );
    if (!missing.length) return short;
    const written = await askForGlosses(missing);
    await Promise.all(
      missing.map(async (word, index) => {
        const definition = definitionOf(word.data.entry);
        const gloss = written?.[index];
        short.set(word.id, gloss || shortened(definition));
        if (gloss) await glosses.put(word.id, { definition, gloss } satisfies Gloss);
      }),
    );
    return short;
  }

  async function askForGlosses(missing: readonly Word[]): Promise<(string | undefined)[] | null> {
    try {
      const reply = await ctx.services.llm.askDetailed({
        system: [
          "You write the tiny glosses a reader sees over difficult words on a book's page.",
          "For each numbered word, give the shortest equivalent in the language named with it that fits the definition:",
          "one to three words, or two to six characters in Chinese and Japanese. An equivalent, not an explanation.",
          "Reply with one line for each word and nothing else: its number in square brackets, then the gloss.",
        ].join("\n"),
        prompt: missing
          .map(
            ({ data }, index) =>
              `[${index + 1}] ${data.term} (in ${data.language}): ${definitionOf(data.entry).slice(0, 240)}`,
          )
          .join("\n"),
        model: LOOKUP_MODEL,
        thinking: "off",
        timeoutMs: REQUEST_TIMEOUT_MS,
      });
      return parseTranslation(reply.value, missing.length).map((gloss) => gloss?.replace(/[.。]$/, "").slice(0, 60));
    } catch (error) {
      // The beginning of the definition stands in, and the next page asks again.
      console.warn("Dictionary: the short meanings could not be written", error);
      return null;
    }
  }
}
