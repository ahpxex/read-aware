/**
 * Translating a passage sentence by sentence, so it can be read beside its
 * original. The model gets the sentences numbered and writes one numbered line
 * for each, which can be shown as it is written and says by itself which
 * sentence it belongs to. What a reply leaves out is asked for again, so the
 * passage is either translated whole or fails.
 */
import { resolveLanguageName, getTargetLanguage, LOOKUP_MODEL } from "./lookup";
import type { TargetLanguage } from "./languages";
import type { DictionaryContext } from "./types";

const TRANSLATIONS_COLLECTION = "translations";
/** One request carries this much of the original at most: a page or so, well inside a reply's limits. */
const MAX_REQUEST_CHARS = 1800;
const MAX_REQUEST_SENTENCES = 40;
const REQUEST_TIMEOUT_MS = 110_000;

/** Sentence for sentence what is translated so far. */
export type Translated = (string | undefined)[];

type CachedTranslation = { language: string; sentences: string[]; translated: string[]; at: string };

export type TranslateInput = {
  sentences: readonly string[];
  /** The text around the passage, when it is more than the passage itself. */
  context?: string;
  bookTitle?: string;
  language?: TargetLanguage;
  /** What an earlier attempt already translated. */
  translated?: Translated;
  signal?: AbortSignal;
};

/** What the numbered lines are: the sentences of a selected passage, or the paragraphs of a page. */
type Unit = "sentence" | "paragraph";

function systemPrompt(language: string, unit: Unit): string {
  return [
    "You are a literary translator embedded in a reading app.",
    unit === "sentence"
      ? `Translate the passage a reader has selected in a book into ${language}.`
      : `Translate the page a reader is at in a book into ${language}, to be read together with the original.`,
    `It is one continuous text, given as numbered ${unit}s. Keep its meaning, tone and register, keep names and`,
    `terms consistent, and write what a good writer of ${language} would write rather than word for word.`,
    ...(unit === "sentence"
      ? [
          `Where the passage is already in ${language}, put it into plain present-day ${language} instead, so that a`,
          "difficult or old-fashioned sentence becomes easy to follow.",
        ]
      : ["A title or a heading stays as short as it is."]),
    "",
    `Reply with one line for each ${unit} and nothing else: its number in square brackets, then its translation.`,
    `[1] the first ${unit} translated`,
    `[2] the second ${unit} translated`,
    `Every ${unit} has its own line, in order: leave none out, and neither join nor split them.`,
    "No notes, no Markdown, and not the original.",
  ].join("\n");
}

const NUMBERED = /^\s*(?:[-*•]\s+)?(?:\*\*)?[[［【(（]?(\d{1,4})[\]］】)）.、:：](?:\*\*)?[:：]?\s*(.*)$/;
const FENCE = /^\s*```/;

/**
 * The numbered lines of a reply so far, by sentence. Lines the model wrapped go
 * on with the sentence before them. With a single sentence to translate, a
 * reply that forgot the number is its translation.
 */
export function parseTranslation(text: string, count: number): Translated {
  const translated: Translated = Array.from({ length: count }, () => undefined);
  let last = 0;
  const loose: string[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (FENCE.test(line)) continue;
    const match = NUMBERED.exec(line);
    const number = match ? Number(match[1]) : 0;
    if (match && number > last && number <= count) {
      last = number;
      translated[number - 1] = match[2]!.trim() || undefined;
    } else if (line.trim()) {
      if (last) translated[last - 1] = [translated[last - 1], line.trim()].filter(Boolean).join(" ");
      else loose.push(line.trim());
    }
  }
  // "[" and "[1" are the beginning of a number, not of a translation.
  if (count === 1 && !last && loose.length && !/^[[［【(（]?\d*$/.test(loose.join(" ")))
    translated[0] = loose.join(" ");
  return translated;
}

/** The next stretch of sentences without a translation that fits one request. */
function nextStretch(sentences: readonly string[], translated: Translated, most: number): number[] {
  const stretch: number[] = [];
  let characters = 0;
  for (const [index, sentence] of sentences.entries()) {
    if (translated[index] !== undefined) {
      if (stretch.length) break;
      continue;
    }
    characters += sentence.length;
    if (stretch.length && (stretch.length >= most || characters > MAX_REQUEST_CHARS)) break;
    stretch.push(index);
  }
  return stretch;
}

const cacheId = (language: string, sentences: readonly string[], bookTitle: string | undefined) =>
  textId(JSON.stringify([language, bookTitle ?? "", sentences]));

/** Stable id over what shapes a translation (FNV-1a over two lanes, base36). */
export function textId(text: string): string {
  let a = 0x811c9dc5;
  let b = 5381;
  for (let index = 0; index < text.length; index++) {
    a = Math.imul(a ^ text.charCodeAt(index), 0x01000193) >>> 0;
    b = (Math.imul(b, 33) ^ text.charCodeAt(index)) >>> 0;
  }
  return `${a.toString(36)}-${b.toString(36)}`;
}

/**
 * Translates the passage, from the cache where it was translated before.
 * `onProgress` sees the translation grow; a cached one resolves without it.
 */
export async function translatePassage(
  ctx: DictionaryContext,
  input: TranslateInput,
  onProgress: (translated: Translated) => void,
): Promise<string[]> {
  const { sentences, bookTitle } = input;
  const language = resolveLanguageName(ctx, input.language ?? getTargetLanguage(ctx));
  const cache = ctx.services.storage.collection(TRANSLATIONS_COLLECTION);
  const id = cacheId(language, sentences, bookTitle);
  const cached = (await cache.get<CachedTranslation>(id))?.data;
  if (cached?.translated?.length === sentences.length) return cached.translated;

  const whole = await translateNumbered(ctx, { ...input, language, unit: "sentence" }, onProgress);
  await cache.put(id, {
    language,
    sentences: [...sentences],
    translated: whole,
    at: new Date().toISOString(),
  } satisfies CachedTranslation);
  return whole;
}

/**
 * A page's paragraphs, each with its translation. `earlier` is how the
 * translation of the paragraph before them ended, when there is one.
 */
export function translateParagraphs(
  ctx: DictionaryContext,
  input: { paragraphs: readonly string[]; before?: string; earlier?: string; bookTitle?: string; language: string },
): Promise<string[]> {
  const { paragraphs, before, ...rest } = input;
  return translateNumbered(ctx, { ...rest, sentences: paragraphs, context: before, unit: "paragraph" }, () => {});
}

type NumberedInput = Omit<TranslateInput, "language"> & { language: string; unit: Unit; earlier?: string };

/** Everything translated, in as many requests as that takes. */
async function translateNumbered(
  ctx: DictionaryContext,
  input: NumberedInput,
  onProgress: (translated: Translated) => void,
): Promise<string[]> {
  const { sentences, signal } = input;
  const translated: Translated = sentences.map((_, index) => input.translated?.[index]);
  let most = MAX_REQUEST_SENTENCES;
  for (;;) {
    signal?.throwIfAborted();
    const stretch = nextStretch(sentences, translated, most);
    if (!stretch.length) break;
    const written = await translateStretch(ctx, { ...input, stretch, translated }, (part) => {
      const shown = [...translated];
      for (const [at, index] of stretch.entries()) shown[index] = part[at];
      onProgress(shown);
    });
    for (const [at, index] of stretch.entries()) translated[index] = written[at];
    if (written.some((line) => line !== undefined)) continue;
    // Nothing usable: the model lost the numbers. One sentence at a time needs none.
    if (stretch.length === 1)
      throw Object.assign(new Error("The model returned no translation"), { code: "ai/unknown" });
    most = 1;
  }
  return translated as string[];
}

async function translateStretch(
  ctx: DictionaryContext,
  request: Omit<NumberedInput, "translated"> & { stretch: number[]; translated: Translated },
  emit: (part: Translated) => void,
): Promise<Translated> {
  const { sentences, stretch, translated, language, unit } = request;
  const first = stretch[0]!;
  // Further into the passage, its own last sentences are the closest context there is.
  const before = sentences.slice(Math.max(0, first - 2), first).join(" ");
  const surrounding = before || request.context?.trim() || undefined;
  const earlier =
    translated
      .slice(Math.max(0, first - 2), first)
      .filter(Boolean)
      .join(" ") || request.earlier;
  const prompt = [
    `Translate the numbered ${unit}s in the host reading context's selection field.`,
    surrounding ? "The surrounding field is the text around them, for understanding only: do not translate it." : "",
    request.bookTitle ? `The book is ${JSON.stringify(request.bookTitle)}.` : "",
    earlier ? `Your translation up to here ended with: ${JSON.stringify(earlier)}. Go on from it.` : "",
  ]
    .filter(Boolean)
    .join("\n");
  let text = "";
  let shown = "";
  const reply = await ctx.services.llm.askDetailed({
    prompt,
    system: systemPrompt(language, unit),
    model: LOOKUP_MODEL,
    thinking: "off",
    timeoutMs: REQUEST_TIMEOUT_MS,
    signal: request.signal,
    readingContext: {
      selection: stretch.map((index, at) => `[${at + 1}] ${sentences[index]}`).join("\n"),
      surrounding,
      required: ["selection"],
    },
    onText: (delta) => {
      text += delta;
      const part = parseTranslation(text, stretch.length);
      const snapshot = JSON.stringify(part);
      if (snapshot === shown || part.every((line) => line === undefined)) return;
      shown = snapshot;
      emit(part);
    },
  });
  const written = parseTranslation(reply.value, stretch.length);
  if (reply.attempts[reply.attempts.length - 1]?.stopReason === "length") {
    // The line the limit cut off is not a translation; it is asked for again.
    const cut = written.reduce((last, line, index) => (line === undefined ? last : index), -1);
    if (cut >= 0) written[cut] = undefined;
  }
  return written;
}
