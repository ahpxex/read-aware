/**
 * Whether words a reader selected are a term to explain or a text to translate.
 * A word, a name and an idiom are a `phrase`; a sentence and anything longer is
 * a `passage`. Counted in words, which every script has once its text is
 * segmented, so the rule is the same for "kick the bucket" and 「守株待兔」.
 */
export type TextExtent = "phrase" | "passage";

/** More words than this are read as a sentence even without its full stop: a line of verse, half a sentence. */
const MAX_PHRASE_WORDS = 5;
/** A closed sentence needs this many: "Stop it!" is as good as an expression. */
const MIN_SENTENCE_WORDS = 3;
/**
 * Chinese and Japanese are counted by character as well: what a segmenter takes
 * for a word there differs from system to system (「不知道」 is one here, two there).
 * Katakana is left to the segmenter, as it spells out long single words.
 */
const DENSE = /[\p{Script=Han}\p{Script=Hiragana}]/gu;
const MAX_PHRASE_CHARACTERS = 8;

const CLOSERS = /[\s"'”’»›」』）)\]】》〉]+$/u;
const SENTENCE_END = /[.!?…。！？｡．؟۔।]$/u;
/** A full stop that belongs to its word: an initial, "e.g.", "Johnson & Johnson Inc." */
const ABBREVIATION_END = /(?:^|[\s(])(?:\p{L}|\S+\.\S+|etc|inc|ltd|co|corp|bros|jr|sr|st|vs|cf|al|vol|no)\.$/iu;

type WordSegmenter = { segment(text: string): Iterable<{ isWordLike?: boolean }> };
let segmenter: WordSegmenter | undefined;
function words(): WordSegmenter {
  segmenter ??= new (
    Intl as unknown as { Segmenter: new (locale?: string, options?: { granularity: "word" }) => WordSegmenter }
  ).Segmenter(undefined, { granularity: "word" });
  return segmenter;
}

export function textExtent(text: string): TextExtent {
  const trimmed = text.trim();
  let count = 0;
  for (const { isWordLike } of words().segment(trimmed)) {
    if (isWordLike && ++count > MAX_PHRASE_WORDS) return "passage";
  }
  const characters = trimmed.match(DENSE)?.length ?? 0;
  if (characters > MAX_PHRASE_CHARACTERS) return "passage";
  const end = trimmed.replace(CLOSERS, "");
  return Math.max(count, characters) >= MIN_SENTENCE_WORDS && SENTENCE_END.test(end) && !ABBREVIATION_END.test(end)
    ? "passage"
    : "phrase";
}
