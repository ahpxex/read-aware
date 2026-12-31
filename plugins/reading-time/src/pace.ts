/**
 * How long a stretch of a book takes this reader.
 *
 * A book's length is first counted in minutes at an ordinary pace, from how
 * much text it has and in which script. What the reader really took for what
 * they have read then scales it: first over their other books, then over this
 * one, each starting from the one before until there is enough reading to tell.
 */

/** Characters a minute at an ordinary pace: a Chinese character or a kana says more than a letter. */
const DENSE_PER_MINUTE = 400;
const LETTERS_PER_MINUTE = 1400;
/** Minutes of ordinary reading that weigh as much as what is assumed before them. */
const PRIOR_MINUTES = 30;
/** Reading a book this much faster or slower than ordinary was not reading it: it was leafed through, or left open. */
const PLAUSIBLE = { min: 0.2, max: 5 };
/** With no text to count (a scan, a comic), this much of the book and of time tells its pace. */
const ENOUGH_WITHOUT_TEXT = { share: 0.03, minutes: 5 };

const DENSE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;

/** Minutes a text of `chars` characters takes at an ordinary pace, judged by a sample of it. */
export function ordinaryMinutes(chars: number, sample: string): number {
  const text = sample.replace(/\s+/g, "");
  const dense = text ? (text.match(DENSE)?.length ?? 0) / text.length : 0;
  return chars * (dense / DENSE_PER_MINUTE + (1 - dense) / LETTERS_PER_MINUTE);
}

/** What the reader did with a book: how much of it is behind them (0..1), and the minutes it took. */
export type Reading = { share: number; minutes: number };
/** One whose length is known, in ordinary minutes. */
export type MeasuredReading = Reading & { length: number };

function measured({ length, share, minutes }: MeasuredReading): { ordinary: number; taken: number } | null {
  const ordinary = length * share;
  if (!(ordinary > 0) || !(minutes > 0)) return null;
  const pace = minutes / ordinary;
  return pace >= PLAUSIBLE.min && pace <= PLAUSIBLE.max ? { ordinary, taken: minutes } : null;
}

const weigh = (assumed: number, readings: readonly MeasuredReading[]): number => {
  const told = readings.flatMap((reading) => measured(reading) ?? []);
  const sum = (key: "ordinary" | "taken") => told.reduce((total, reading) => total + reading[key], 0);
  return (assumed * PRIOR_MINUTES + sum("taken")) / (PRIOR_MINUTES + sum("ordinary"));
};

/** How many times the ordinary minutes this reader takes, by the books they have read in. */
export const readerPace = (books: readonly MeasuredReading[]): number => weigh(1, books);

/** Minutes the whole book takes this reader; null when nothing tells. */
export function bookMinutes(length: number | null, reading: Reading, pace: number): number | null {
  if (length !== null) return length * weigh(pace, [{ ...reading, length }]);
  const { share, minutes } = reading;
  return share >= ENOUGH_WITHOUT_TEXT.share && minutes >= ENOUGH_WITHOUT_TEXT.minutes ? minutes / share : null;
}
