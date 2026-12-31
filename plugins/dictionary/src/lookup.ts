/**
 * The dictionary ENGINE — this plugin's own since the host's
 * `service:dictionary` was retired. The lexicographer prompt runs through the
 * LLM host service with thinking off and streams its entry in the line format
 * of entry-stream.ts, gist first, so callers can show the entry as it is
 * written. A reply that ignores the format falls back to the service's
 * structured mode. Entries cache in the "lookups" document collection, and
 * the explanation language is a plugin preference ("auto" follows `ctx.locale`).
 */
import type { PluginDictionaryEntry } from "@read-aware/plugin-types";
import { entryFormatInstruction, hasMeaning, parseStreamedEntry } from "./entry-stream";
import { LANGUAGE_NAME_BY_VALUE, isTargetLanguage, type TargetLanguage } from "./languages";
import type { DictionaryContext } from "./types";

const LANGUAGE_KEY = "language";
const LOOKUPS_COLLECTION = "lookups";

export function getTargetLanguage(ctx: DictionaryContext): TargetLanguage {
  const raw = ctx.services.storage.get(LANGUAGE_KEY);
  return isTargetLanguage(raw) ? raw : "auto";
}

const languageListeners = new Set<() => void>();

/** Hears of every change of the language, wherever in the plugin it was made. */
export function onTargetLanguage(listener: () => void): void {
  languageListeners.add(listener);
}

export async function saveTargetLanguage(ctx: DictionaryContext, language: TargetLanguage): Promise<void> {
  const before = getTargetLanguage(ctx);
  await ctx.services.storage.set(LANGUAGE_KEY, language);
  if (language !== before) for (const listener of languageListeners) listener();
}

/** Resolve a preference (possibly "auto") to a model-ready language name. */
export function resolveLanguageName(ctx: DictionaryContext, language: TargetLanguage): string {
  const concrete = language === "auto" ? (isTargetLanguage(ctx.locale) ? ctx.locale : "en") : language;
  return concrete === "auto" ? "English" : LANGUAGE_NAME_BY_VALUE[concrete];
}

const ENTRY_SCHEMA: Record<string, unknown> = {
  type: "object",
  properties: {
    headword: { type: "string", description: "The term, kept in its original language" },
    pronunciation: { type: "string", description: "IPA; omit when unsure" },
    gist: {
      type: "string",
      description:
        "One or two plain sentences on what the term means; with a passage, what it means there, joining its basic meaning with how the passage uses it",
    },
    senses: {
      type: "array",
      items: {
        type: "object",
        properties: {
          partOfSpeech: { type: "string" },
          definition: { type: "string" },
          examples: { type: "array", items: { type: "string" } },
        },
        required: ["definition"],
      },
    },
    etymology: { type: "string", description: "Origin and roots; omit if genuinely unknown" },
  },
  required: ["headword", "senses"],
};

/** The manifest's model choice: the user's dictionary model, or the app's Fast model. */
export const LOOKUP_MODEL = { choice: "lookup" } as const;

const SYSTEM_PROMPT = [
  "You are a meticulous lexicographer embedded in a reading app.",
  "Given a term (a word or short phrase) and, optionally, the sentence it appears in,",
  "produce a rich, accurate dictionary entry.",
  "Requirements: write detailed, precise definitions — never a bare one-word gloss;",
  "give 1–2 natural example sentences per sense; cover the common senses of the term;",
  "include etymology whenever you know it.",
].join(" ");

/** Tolerant normalization of the schema-validated reply into the entry shape. */
function normalizeEntry(parsed: Partial<PluginDictionaryEntry>, term: string): PluginDictionaryEntry {
  const senses = Array.isArray(parsed.senses)
    ? parsed.senses
        .filter((sense) => !!sense && typeof sense.definition === "string")
        .map((sense) => ({
          partOfSpeech: typeof sense.partOfSpeech === "string" ? sense.partOfSpeech : "",
          definition: sense.definition,
          examples: Array.isArray(sense.examples)
            ? sense.examples.filter((example): example is string => typeof example === "string")
            : [],
        }))
    : [];
  return {
    headword: typeof parsed.headword === "string" && parsed.headword.trim() ? parsed.headword.trim() : term,
    pronunciation: typeof parsed.pronunciation === "string" ? parsed.pronunciation : undefined,
    gist: typeof parsed.gist === "string" && parsed.gist.trim() ? parsed.gist.trim() : undefined,
    senses,
    etymology: typeof parsed.etymology === "string" ? parsed.etymology : undefined,
  };
}

/** Stable cache id over the inputs that shape an entry (djb2, base36). */
export function lookupCacheId(
  term: string,
  languageName: string,
  context: string | undefined,
  bookTitle: string | undefined,
): string {
  const text = JSON.stringify([languageName, term.trim().toLowerCase(), context?.trim() ?? "", bookTitle ?? ""]);
  let hash = 5381;
  for (let i = 0; i < text.length; i += 1) {
    hash = ((hash * 33) ^ text.charCodeAt(i)) >>> 0;
  }
  return hash.toString(36);
}

type CachedLookup = {
  term: string;
  language: string;
  entry: PluginDictionaryEntry;
  context?: string;
  at: string;
};

export type LookUpTermInput = {
  term: string;
  source?: "selection" | "provided";
  context?: string;
  bookTitle?: string;
  /** Target language override; omitted means the saved preference. */
  language?: TargetLanguage;
  /** Nobody waits for the entry any more; it is given up unless another lookup does. */
  signal?: AbortSignal;
};

/** Called with each readable stage of an entry being written; it must not throw. */
export type EntryProgress = (entry: PluginDictionaryEntry) => void;

/** One entry being written, shared by every lookup of the same request meanwhile. */
type Flight = {
  progress: { latest?: PluginDictionaryEntry };
  listeners: Set<EntryProgress>;
  result: Promise<PluginDictionaryEntry>;
  /** How many lookups wait for it. */
  waiting: number;
  stop: AbortController;
};
const flights = new WeakMap<DictionaryContext, Map<string, Flight>>();

/**
 * The entry for a term, from the cache or written by the model. `onProgress`
 * sees the entry as it streams in, starting once it has a meaning to read; a
 * cached entry resolves without progress. A second lookup of a request that
 * is still being written joins it rather than starting another.
 */
export async function lookUpTerm(
  ctx: DictionaryContext,
  input: LookUpTermInput,
  onProgress?: EntryProgress,
): Promise<{ entry: PluginDictionaryEntry; language: string }> {
  const { signal } = input;
  signal?.throwIfAborted();
  const term = input.term.trim();
  const languageName = resolveLanguageName(ctx, input.language ?? getTargetLanguage(ctx));
  const cache = ctx.services.storage.collection(LOOKUPS_COLLECTION);
  const context = input.context?.trim() ? input.context : undefined;
  const id = lookupCacheId(term, languageName, context, input.bookTitle);
  const cached = await cache.get<CachedLookup>(id);
  if (cached?.data?.entry && Array.isArray(cached.data.entry.senses)) {
    return { entry: cached.data.entry, language: languageName };
  }
  signal?.throwIfAborted();

  const selected = input.source === "selection";
  const prompt = [
    selected
      ? "Define the term supplied in the host reading context's selection field."
      : `Term to define: ${JSON.stringify(term)}.`,
    context
      ? "Use the host reading context's surrounding field to identify its meaning in the passage. " +
        "Only the gist speaks about the passage; the senses, examples and etymology describe the term in general."
      : "",
    input.bookTitle ? `The book is ${JSON.stringify(input.bookTitle)}.` : "",
    "Write every human-readable field (definitions, part-of-speech labels, examples, " +
      `etymology, gist) in ${languageName}.`,
    "Keep the headword itself in its original language.",
  ]
    .filter(Boolean)
    .join("\n");

  const readingContext =
    selected || context
      ? {
          selection: selected ? term : undefined,
          surrounding: context,
          // A fragment lost on the way fails the request instead of caching the answer to a different one.
          required: [...(selected ? ["selection" as const] : []), ...(context ? ["surrounding" as const] : [])],
        }
      : undefined;

  let inFlight = flights.get(ctx);
  if (!inFlight) flights.set(ctx, (inFlight = new Map()));
  let flight = inFlight.get(id);
  if (!flight) {
    const flying = inFlight;
    // Progress can arrive before writeEntry returns, so its targets exist first.
    const progress: Flight["progress"] = {};
    const listeners = new Set<EntryProgress>();
    if (onProgress) listeners.add(onProgress);
    const stop = new AbortController();
    const result = writeEntry(ctx, { term, languageName, prompt, readingContext, signal: stop.signal }, (entry) => {
      progress.latest = entry;
      for (const listener of listeners) listener(entry);
    })
      .then(async (entry) => {
        await cache.put(id, {
          term,
          language: languageName,
          entry,
          context,
          at: new Date().toISOString(),
        } satisfies CachedLookup);
        return entry;
      })
      .finally(() => {
        if (flying.get(id)?.listeners === listeners) flying.delete(id);
      });
    flight = { progress, listeners, result, waiting: 0, stop };
    inFlight.set(id, flight);
  } else if (onProgress) {
    flight.listeners.add(onProgress);
    if (flight.progress.latest) onProgress(flight.progress.latest);
  }
  const joined = flight;
  joined.waiting += 1;
  let leave = () => {};
  const left = new Promise<never>((_, reject) => {
    leave = () => {
      reject(signal?.reason);
      joined.waiting -= 1;
      if (joined.waiting) return;
      if (inFlight.get(id) === joined) inFlight.delete(id);
      joined.stop.abort();
    };
  });
  signal?.addEventListener("abort", leave, { once: true });
  try {
    return { entry: await (signal ? Promise.race([joined.result, left]) : joined.result), language: languageName };
  } finally {
    signal?.removeEventListener("abort", leave);
    if (onProgress) joined.listeners.delete(onProgress);
  }
}

/**
 * Streams one entry. A reply cut off by the output limit is a failure, so a
 * half-written entry is never cached or saved; a reply with no sense in it
 * (the model ignored the line format) is asked again in structured mode.
 */
async function writeEntry(
  ctx: DictionaryContext,
  request: {
    term: string;
    languageName: string;
    prompt: string;
    readingContext: Parameters<DictionaryContext["services"]["llm"]["ask"]>[0]["readingContext"];
    signal: AbortSignal;
  },
  emit: EntryProgress,
): Promise<PluginDictionaryEntry> {
  const { term, languageName, prompt, readingContext, signal } = request;
  let text = "";
  let shown = "";
  const reply = await ctx.services.llm.askDetailed({
    prompt,
    system: `${SYSTEM_PROMPT}\n\n${entryFormatInstruction(languageName)}`,
    model: LOOKUP_MODEL,
    thinking: "off",
    readingContext,
    signal,
    onText: (delta) => {
      text += delta;
      const entry = parseStreamedEntry(text, term);
      const snapshot = JSON.stringify(entry);
      if (snapshot === shown || !hasMeaning(entry)) return;
      shown = snapshot;
      emit(entry);
    },
  });
  if (reply.attempts[reply.attempts.length - 1]?.stopReason === "length")
    throw Object.assign(new Error("The dictionary entry was cut off by the output limit"), { code: "ai/unknown" });
  const streamed = parseStreamedEntry(reply.value, term);
  if (streamed.senses.length) return streamed;

  console.warn("Dictionary: the streamed entry had no senses; asking again in structured mode");
  const structured = normalizeEntry(
    (await ctx.services.llm.ask({
      prompt,
      system: SYSTEM_PROMPT,
      schema: ENTRY_SCHEMA,
      model: LOOKUP_MODEL,
      thinking: "off",
      readingContext,
      signal,
    })) as Partial<PluginDictionaryEntry>,
    term,
  );
  return { ...structured, gist: structured.gist ?? streamed.gist };
}
