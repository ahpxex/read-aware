/** A title as a spine has it: without the subtitle, which has no room there. */
export function spineTitle(title: string): string {
  const [main] = title.split(/\s*[:：;；(（[【—–]|\s+-\s/u);
  return main?.trim() || title;
}

/** Runs a line may break inside anyway: Chinese, Japanese, Korean. */
const BREAKS_ANYWHERE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/**
 * The size of a title on a spine: the smallest of the app's sizes, or smaller
 * where its longest word would not fit the line and break in the middle. In
 * `cqi`, so the spine is a size container.
 */
export function spineTitleSize(title: string): string {
  const longest = Math.max(
    1,
    ...title
      .split(BREAKS_ANYWHERE)
      .flatMap((run) => run.split(/[\s\p{Pd}/]+/u))
      .map((word) => word.length * (/\p{Script=Cyrillic}/u.test(word) ? 0.68 : 0.62)),
  );
  return `clamp(0.5rem, ${(100 / longest).toFixed(1)}cqi, 0.6875rem)`;
}
