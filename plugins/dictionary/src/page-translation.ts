/**
 * The book's translation on its pages, paragraph by paragraph, as the reader
 * gets to it. What is translated is kept with the book, so a page read again is
 * there at once and costs nothing. The reader paid for it once: it goes to
 * their other devices too (`syncedCollections`), one document per paragraph.
 */
import type { PluginPageNote, PluginPageRequest, PluginView } from "@read-aware/plugin-types";
import { localDateStamp } from "./format";
import { LANGUAGE_VALUE_BY_NAME, isTargetLanguage, languageOptions } from "./languages";
import { getTargetLanguage, onTargetLanguage, resolveLanguageName, saveTargetLanguage } from "./lookup";
import { pageRevision } from "./page-revision";
import { localized, tr } from "./strings";
import { textId, translateParagraphs } from "./translate";
import type { DictionaryContext, DictionaryPluginContext } from "./types";

const PARAGRAPHS_COLLECTION = "paragraphs";
const TODAY_KEY = "translatedToday";
const LIMIT_KEY = "dailyLimit";
/** In characters of the original: about a chapter, a long evening's reading, a short book. */
const LIMITS = [20_000, 100_000, 300_000];

type Paragraph = { language: string; translation: string; at: string };
type Today = { date: string; characters: number };

/** Of the paragraphs the page went without, so many are watched for: some pages' worth. */
const MOST_WAITING = 60;

/** What a paragraph's translation is kept under: the same words in another book read the same. */
const paragraphId = (language: string, text: string) => textId(JSON.stringify([language, text]));

function today(ctx: DictionaryContext): Today {
  const date = localDateStamp(new Date());
  const kept = ctx.services.storage.get(TODAY_KEY) as Partial<Today> | null | undefined;
  return kept?.date === date && typeof kept.characters === "number"
    ? { date, characters: kept.characters }
    : { date, characters: 0 };
}

const dailyLimit = (ctx: DictionaryContext): number | null => {
  const kept = ctx.services.storage.get(LIMIT_KEY);
  return LIMITS.find((limit) => limit === kept) ?? null;
};

const HAN = /\p{Script=Han}/gu;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HANGUL = /\p{Script=Hangul}/u;

/** Whether a paragraph is in the language it would be translated into: what it is written in says more than its label. */
export function isAlreadyIn(target: string, text: string, declared: string | undefined): boolean {
  const [base] = target.toLowerCase().split("-");
  if (KANA.test(text)) return base === "ja";
  if (HANGUL.test(text)) return base === "ko";
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  if ((text.match(HAN)?.length ?? 0) * 2 > letters) {
    if (base !== "zh") return base === "ja" && declared?.toLowerCase().startsWith("ja") === true;
    // "zh" alone does not say which of the two scripts.
    const traditional = /-(hant|tw|hk|mo)\b/i.test(declared ?? "")
      ? true
      : /-(hans|cn|sg)\b/i.test(declared ?? "")
        ? false
        : undefined;
    return traditional === undefined || traditional === /-hant$/i.test(target);
  }
  if (base === "zh" || base === "ja" || base === "ko") return false;
  return declared?.toLowerCase().split("-")[0] === base;
}

export function registerPageTranslation(ctx: DictionaryPluginContext): void {
  const cache = ctx.services.storage.collection(PARAGRAPHS_COLLECTION);
  /** The day the reader was told that the limit is reached; the page says it once. */
  let toldOn: string | undefined;
  // One request after another adds to the day's count.
  let counting: Promise<void> = Promise.resolve();
  const count = (characters: number) => {
    counting = counting
      .then(() => {
        const { date, characters: before } = today(ctx);
        return ctx.services.storage.set(TODAY_KEY, { date, characters: before + characters });
      })
      .catch((error: unknown) => console.warn("Dictionary: the day's translation could not be counted", error));
    return counting;
  };

  const registration = ctx.contributions.pageContents.register({
    id: "translation",
    title: localized("pageTranslation"),
    icon: "translate",
    placements: ["below", "beside", "margin"],
    provide: (request) => translated(request),
    options: () => options(),
  });
  const askAnew = pageRevision(registration);
  onTargetLanguage(askAnew);

  /**
   * Paragraphs that have no translation yet, by what it will be kept under: the
   * model did not answer, or the day's limit is reached. Another device may
   * have them, and what it translated arrives in its own time.
   */
  const waiting = new Set<string>();
  ctx.services.storage.observeDocuments(
    // One row is enough to hear of every write: the page's cursor follows the whole collection.
    { collection: PARAGRAPHS_COLLECTION, kind: "page", filter: { limit: 1 } },
    async (change) => {
      if (change.status === "error") {
        console.warn("Dictionary: the translations could not be watched", change.errorCode);
        return;
      }
      const arrived = await Promise.all([...waiting].map(async (id) => ((await cache.get(id)) ? id : null)));
      const here = arrived.filter((id) => id !== null && waiting.delete(id));
      if (here.length) askAnew();
    },
  );

  async function translated({ book, passages, before }: PluginPageRequest): Promise<Record<string, PluginPageNote>> {
    const language = resolveLanguageName(ctx, getTargetLanguage(ctx));
    const target = LANGUAGE_VALUE_BY_NAME[language] ?? "en";
    const notes: Record<string, PluginPageNote> = {};
    const missing: typeof passages = [];
    await Promise.all(
      passages.map(async (passage) => {
        if (isAlreadyIn(target, passage.text, passage.language)) return;
        const kept = (await cache.get<Paragraph>(paragraphId(language, passage.text)))?.data;
        if (kept?.translation) notes[passage.id] = { kind: "text", text: kept.translation, language: target };
        else missing.push(passage);
      }),
    );
    if (!missing.length) return notes;
    // The answers from the collection come in any order; the text has one.
    missing.sort((a, b) => passages.indexOf(a) - passages.indexOf(b));
    const ids = missing.map(({ text }) => paragraphId(language, text));
    for (const id of ids) waiting.add(id);
    for (const id of waiting) {
      if (waiting.size <= MOST_WAITING) break;
      waiting.delete(id);
    }
    const limit = dailyLimit(ctx);
    const { date, characters } = today(ctx);
    if (limit !== null && characters >= limit) {
      if (toldOn !== date) {
        toldOn = date;
        notes[missing[0]!.id] = { kind: "text", text: tr(ctx.locale, "limitReached"), language: ctx.locale };
      }
      return notes;
    }
    // A new day: what the limit left out yesterday can be asked for again.
    if (toldOn) {
      toldOn = undefined;
      askAnew();
    }
    const earlier = before ? (await cache.get<Paragraph>(paragraphId(language, before)))?.data.translation : undefined;
    const written = await translateParagraphs(ctx, {
      paragraphs: missing.map(({ text }) => text),
      before,
      earlier: earlier?.slice(-300),
      bookTitle: book.title,
      language,
    });
    for (const id of ids) waiting.delete(id);
    await count(missing.reduce((sum, { text }) => sum + text.length, 0));
    const at = new Date().toISOString();
    await Promise.all(
      missing.map((passage, index) => {
        const translation = written[index]!;
        notes[passage.id] = { kind: "text", text: translation, language: target };
        return cache.put(ids[index]!, { language, translation, at } satisfies Paragraph, {
          bookId: book.id,
        });
      }),
    );
    return notes;
  }

  function options(): PluginView {
    const number = new Intl.NumberFormat(ctx.locale);
    const limit = dailyLimit(ctx);
    return {
      kind: "blocks",
      blocks: [
        {
          kind: "form",
          submitMode: "change",
          fields: [
            {
              kind: "select",
              id: "language",
              label: tr(ctx.locale, "translateInto"),
              value: getTargetLanguage(ctx),
              options: languageOptions(ctx.locale),
            },
            {
              kind: "select",
              id: "limit",
              label: tr(ctx.locale, "dailyLimit"),
              value: limit === null ? "none" : String(limit),
              options: [
                { value: "none", label: tr(ctx.locale, "noLimit") },
                ...LIMITS.map((value) => ({
                  value: String(value),
                  label: tr(ctx.locale, "limitCharacters", { n: number.format(value) }),
                })),
              ],
              helperText: tr(ctx.locale, "translatedToday", { n: number.format(today(ctx).characters) }),
            },
          ],
          onSubmit: async (values) => {
            if (isTargetLanguage(values.language)) await saveTargetLanguage(ctx, values.language);
            const next = LIMITS.find((value) => String(value) === values.limit) ?? null;
            if (next !== dailyLimit(ctx)) {
              await ctx.services.storage.set(LIMIT_KEY, next);
              toldOn = undefined;
              askAnew();
            }
          },
        },
        { kind: "text", text: tr(ctx.locale, "pageTranslationHint"), variant: "caption", tone: "subtle" },
      ],
    };
  }
}
