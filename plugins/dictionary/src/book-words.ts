/**
 * The words panel beside an open book: the saved words that stand on the page
 * in front of the reader, whichever book they were first looked up in, then
 * the rest of those looked up in this one. It follows the page and the list.
 */
import type {
  HeaderActionInput,
  PluginBlock,
  PluginDocument,
  PluginListItem,
  PluginView,
  PluginViewContent,
  PluginViewResult,
} from "@read-aware/plugin-types";
import { definitionOf, foldCase } from "./format";
import { tr } from "./strings";
import type { DictionaryPluginContext, SavedWord } from "./types";
import { wordDetailView } from "./views";
import { wordCollection, WORDS_COLLECTION } from "./words";

type Word = PluginDocument<SavedWord>;
type Book = NonNullable<HeaderActionInput["book"]>;

/** More words than this in the book, and the list can be searched. */
const SEARCHABLE_FROM = 12;

const LETTER = /[\p{L}\p{M}\p{N}]/u;
/** Scripts written without spaces between words: there a word has no edge to look for. */
const UNSPACED = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u;

/** The characters at a text's edges, whole where they take two code units. */
const firstOf = (text: string): string | undefined => /^./su.exec(text)?.[0];
const lastOf = (text: string): string | undefined => /.$/su.exec(text)?.[0];

/** Where `term` first stands in `page` as a word of its own, or -1; both already case-folded. */
export function placeIn(page: string, term: string): number {
  if (!term) return -1;
  const joined = (inside: string, outside: string | undefined) =>
    outside !== undefined && LETTER.test(outside) && LETTER.test(inside) && !UNSPACED.test(inside);
  const first = firstOf(term)!;
  const last = lastOf(term)!;
  for (let at = page.indexOf(term); at !== -1; at = page.indexOf(term, at + 1)) {
    const before = lastOf(page.slice(Math.max(0, at - 2), at));
    const after = firstOf(page.slice(at + term.length, at + term.length + 2));
    if (!joined(first, before) && !joined(last, after)) return at;
  }
  return -1;
}

export const standsIn = (page: string, term: string): boolean => placeIn(page, term) !== -1;

const pageText = (text: string) => foldCase(text).replace(/\s+/g, " ");

/** The saved words on the page, in the order the page has them. */
export function wordsOnPage(words: Word[], visibleText: string): Word[] {
  const page = pageText(visibleText);
  if (!page) return [];
  const found: { word: Word; at: number }[] = [];
  for (const word of words) {
    // As it was selected, or as the dictionary lists it.
    const forms = [word.data.term, word.data.entry.headword ?? ""].map((form) => pageText(form).trim());
    const form = forms.find((candidate) => standsIn(page, candidate));
    if (form !== undefined) found.push({ word, at: page.indexOf(form) });
  }
  return found.sort((a, b) => a.at - b.at).map(({ word }) => word);
}

/** The panel as it opens, and a source of its changes while it is on screen. */
export async function bookWordsView(ctx: DictionaryPluginContext, book: Book): Promise<PluginView> {
  let words = await wordCollection(ctx).list<SavedWord>();
  let page = await visiblePage(ctx, book.id);
  const content = () => bookWords(ctx, book, words, page);
  return {
    ...content(),
    live: {
      subscribe(channel) {
        let revision = 0;
        let shown = "";
        const publish = async () => {
          // A page turn that brings no other words leaves the list alone.
          const next = JSON.stringify([
            wordsOnPage(words, page).map((word) => [word.id, word.revision]),
            words.map((word) => [word.id, word.revision]),
          ]);
          if (next === shown) return;
          shown = next;
          await ctx.services.ui.publishView(channel, { revision: ++revision, view: content() });
        };
        const saved = ctx.services.storage.observeDocuments(
          // One row is enough to hear of every write: the page's cursor follows the whole collection.
          { collection: WORDS_COLLECTION, kind: "page", filter: { limit: 1 } },
          async (change) => {
            if (change.status === "error") {
              console.warn("Dictionary: the saved words could not be read again", change.errorCode);
              return;
            }
            words = await wordCollection(ctx).list<SavedWord>();
            await publish();
          },
        );
        const reading = ctx.domains.reading.events.observeSession(async (session) => {
          if (session.bookId !== book.id || session.status !== "ready" || session.visibleText === page) return;
          page = session.visibleText;
          await publish();
        });
        return {
          dispose() {
            saved.dispose();
            reading.dispose();
          },
        };
      },
    },
  };
}

async function visiblePage(ctx: DictionaryPluginContext, bookId: string): Promise<string> {
  const session = await ctx.domains.reading.queries.session();
  return session.bookId === bookId && session.status === "ready" ? session.visibleText : "";
}

function bookWords(ctx: DictionaryPluginContext, book: Book, words: Word[], page: string): PluginViewContent {
  const here = wordsOnPage(words, page);
  const onPage = new Set(here.map((word) => word.id));
  const others = words.filter((word) => word.bookId === book.id && !onPage.has(word.id));
  const item = (word: Word): PluginListItem => ({
    id: word.id,
    title: word.data.term,
    subtitle: definitionOf(word.data.entry),
    keywords: [word.data.language, word.data.context].filter((value): value is string => Boolean(value)),
    presentation: "push",
    onSelect: () => ({ view: wordHere(ctx, book, word) }),
  });
  if (here.length === 0 && others.length === 0)
    return {
      kind: "list",
      items: [],
      emptyText: tr(ctx.locale, "emptyBookWords", { action: tr(ctx.locale, "lookUp") }),
    };
  const blocks: PluginBlock[] = [];
  if (here.length > 0)
    blocks.push({
      kind: "section",
      title: tr(ctx.locale, "onThisPage"),
      blocks: [{ kind: "list", items: here.map(item) }],
    });
  if (others.length > 0)
    blocks.push({
      kind: "section",
      title: tr(ctx.locale, here.length > 0 ? "elsewhereInBook" : "inThisBook"),
      blocks: [
        {
          kind: "list",
          items: others.map(item),
          ...(others.length >= SEARCHABLE_FROM
            ? { searchable: true, searchPlaceholder: tr(ctx.locale, "searchSavedWords") }
            : {}),
        },
      ],
    });
  return { kind: "blocks", blocks };
}

/** A word's entry in the panel: with the way to where it was read, and back to the panel once it is deleted. */
function wordHere(ctx: DictionaryPluginContext, book: Book, word: Word): PluginView {
  const { range } = word.data;
  const goTo = ctx.domains.reading.commands?.goTo;
  return wordDetailView(ctx, word, {
    place:
      range && range.bookId === book.id && goTo
        ? async (): Promise<PluginViewResult> => {
            await goTo({ ...range });
            // On a phone the panel is a sheet over the page it has just turned to.
            const panels = await ctx.services.ui.reader?.snapshot();
            return panels?.layout === "exclusive" ? { close: true } : undefined;
          }
        : undefined,
    afterRemoval: async () => ({ view: await bookWordsView(ctx, book), navigation: "reset" }),
  });
}
