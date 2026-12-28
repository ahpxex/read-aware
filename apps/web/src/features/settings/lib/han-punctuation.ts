import { curatedFontId, type ReaderFontFamily } from "./reader-settings";
import { getCuratedFont } from "./curated-fonts";

/**
 * Chinese punctuation that Unicode shares with Latin: curly double quotes, the
 * ellipsis, the dash and the middle dot. A font stack led by a Latin face draws
 * them as Latin does, on the baseline and narrow, and breaks the double dash in
 * two. These faces hold nothing but those characters, from the font that draws
 * the Chinese around them. The single quotes are left out: in a Chinese book
 * they are mostly the apostrophes of foreign names.
 *
 * `css` declares them for a book page; the app declares the same in index.css.
 *
 * Null where the reading font is not known to be Latin only: a Chinese one has
 * its own, and what a system or imported font covers cannot be told here.
 */
export function hanPunctuation(fontFamily: ReaderFontFamily): { family: string; css: string } | null {
  const curatedId = curatedFontId(fontFamily);
  const kind = curatedId ? getCuratedFont(curatedId)?.kind : undefined;
  if (!kind || kind === "cjk") return null;
  const [regular, bold, range] =
    kind === "serif"
      ? [
          ["Songti SC", "SimSun", "Noto Serif CJK SC"],
          ["Songti SC Bold", "Noto Serif CJK SC Bold"],
          "U+201C-201D, U+2026, U+2014",
        ]
      : [
          ["PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC"],
          ["PingFang SC Semibold", "Microsoft YaHei Bold", "Noto Sans CJK SC Bold"],
          "U+201C-201D, U+2026, U+2014, U+00B7",
        ];
  const family = `ra-han-punctuation-${kind}`;
  const face = (weight: string, names: string[]) => `
    @font-face {
      font-family: "${family}";
      font-weight: ${weight};
      src: ${names.map((name) => `local("${name}")`).join(", ")};
      unicode-range: ${range};
    }`;
  return { family, css: face("100 500", regular) + face("600 900", bold) };
}
