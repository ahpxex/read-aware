/** The share of a cover's width its title may fill, between the margins. */
const TITLE_WIDTH = 0.8;
/** How wide a letter of the display serif is, in ems: a little over its average, so that a wide word still fits. */
const LETTER_WIDTH = 0.58;
/** The same for Cyrillic, whose letters are nearly all as wide as an n. */
const CYRILLIC_LETTER_WIDTH = 0.66;
/** Runs written without spaces that a line may break inside anyway: Chinese, Japanese, Korean. */
const BREAKS_ANYWHERE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/**
 * The size of a title set on a cover of any width: the usual one, or the size
 * at which its longest word fits on one line of a narrow cover, so that no
 * word breaks in the middle. In `cqi`, so the cover is a size container. A
 * title of many words starts a step smaller instead of shouting clipped lines.
 */
export function coverTitleSize(title: string): string {
  const widest = Math.max(
    LETTER_WIDTH,
    ...title
      .split(BREAKS_ANYWHERE)
      .flatMap((run) => run.split(/[\s\p{Pd}/_]+/u))
      .map((word) => word.length * (/\p{Script=Cyrillic}/u.test(word) ? CYRILLIC_LETTER_WIDTH : LETTER_WIDTH)),
  );
  const fits = (100 * TITLE_WIDTH) / widest;
  return `clamp(0.625rem, ${fits.toFixed(1)}cqi, ${title.length > 48 ? "0.875rem" : "1rem"})`;
}
