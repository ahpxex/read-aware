/** A title as a spine has it: without the subtitle, which has no room there. */
export function spineTitle(title: string): string {
  const [main] = title.split(/\s*[:：;；(（[【—–]|\s+-\s/u);
  return main?.trim() || title;
}

/** Runs a line may break inside anyway: Chinese, Japanese, Korean. */
const BREAKS_ANYWHERE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/** The longest word, in ems. */
const longestWord = (title: string) =>
  Math.max(
    1,
    ...title
      .split(BREAKS_ANYWHERE)
      .flatMap((run) => run.split(/[\s\p{Pd}/]+/u))
      .map((word) => word.length * (/\p{Script=Cyrillic}/u.test(word) ? 0.68 : 0.62)),
  );

/** What a spine of the narrowest pile holds at the smallest size, in ems. */
const WIDEST_WORD = 7.5;

/** Whether a title may take two lines: one with a longer word would break inside it, and is cut short on one line instead. */
export const wrapsOnSpine = (title: string) => longestWord(title) <= WIDEST_WORD;

/**
 * The size of a title on a spine: the smallest of the app's sizes, or smaller
 * where its longest word would not fit the line. In `cqi`, so the spine is a
 * size container.
 */
export const spineTitleSize = (title: string) =>
  `clamp(0.5rem, ${(100 / longestWord(title)).toFixed(1)}cqi, 0.6875rem)`;
