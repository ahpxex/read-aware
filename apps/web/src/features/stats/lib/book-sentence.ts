/** Sentences with books in them: the catalogs hold the words, and the page puts the books in. */
import { formatList } from "@/i18n";

/** Stands for a book in a sentence until the page puts it there (U+FFFC, the object replacement character). */
export const BOOK = "\uFFFC";

/** The places of several books, joined as the language joins names. Of more than four, three are named and the rest counted. */
export function bookPlaces(count: number, more: (count: number) => string): { places: string; named: number } {
  const named = count > 4 ? 3 : count;
  const items = Array.from({ length: named }, () => BOOK);
  return { places: formatList(named < count ? [...items, more(count - named)] : items), named };
}

// The marks Chinese and Japanese set round a title are as wide as a letter,
// and so is what stands next to them; half of each is empty.
const FULL_WIDTH_BEFORE = /[，。、；：！？（《『「》』」）]$/u;
const FULL_WIDTH_AFTER = /^[，。、；：！？）》』」《『「（]/u;
const OPENS = /^[《『「]/u;
const CLOSES = /[》』」]$/u;

/** What goes between a sentence and the next: nothing after a full-width stop, which brings its own space. */
export const spaceAfter = (sentence: string) => (/[。！？]$/u.test(sentence) ? "" : " ");

export type SentencePart =
  | { text: string }
  | {
      /** Which of the books. */
      book: number;
      open: string;
      close: string;
      /** The empty half of its mark goes, beside another that brings one. */
      tightBefore: boolean;
      tightAfter: boolean;
    };

/** A sentence taken apart at its books. `quote` puts the language's marks round a title. */
export function sentenceParts(sentence: string, quote: (title: string) => string): SentencePart[] {
  const [open = "", close = ""] = quote(BOOK).split(BOOK);
  const texts = sentence.split(BOOK);
  return texts.flatMap((text, index): SentencePart[] => {
    const words: SentencePart[] = text ? [{ text }] : [];
    if (index === texts.length - 1) return words;
    return [
      ...words,
      {
        book: index,
        open,
        close,
        tightBefore: OPENS.test(open) && FULL_WIDTH_BEFORE.test(text),
        tightAfter: CLOSES.test(close) && FULL_WIDTH_AFTER.test(texts[index + 1]!),
      },
    ];
  });
}
