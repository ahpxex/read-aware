import { curatedFontId, systemFontFamily, type ReaderFontFamily } from "./reader-settings";
import { getCuratedFont } from "./curated-fonts";

/**
 * Two faces at one font size are not one size to the eye: what counts is how
 * tall the small letters stand, and in Inter that is 0.546 of the size, in
 * Times 0.447. The page is tuned in Inter, so other faces are drawn as tall as
 * Inter's, and choosing a face no longer means choosing the size again.
 */
const INTER_X_HEIGHT = 0.546;

/** A display face with tiny small letters is not blown up past this. */
const MAX_ENLARGEMENT = 1.25;

const measured = new Map<string, number | null>();

/** The height of a face's `x` as a share of the font size, or null where it cannot be measured. */
function measureXHeight(family: string): number | null {
  const known = measured.get(family);
  if (known !== undefined) return known;
  const context = document.createElement("canvas").getContext("2d");
  if (!context) return null;
  context.font = `1000px "${family.replace(/["\\]/g, "")}"`;
  const height = context.measureText("x").actualBoundingBoxAscent / 1000;
  const xHeight = Number.isFinite(height) && height > 0 ? height : null;
  measured.set(family, xHeight);
  return xHeight;
}

/**
 * The `font-size-adjust` that evens out a reading font, or null to leave it at
 * its own size: a Chinese face is judged by its characters, and an imported or
 * plugin font may not have loaded yet, so there is nothing to measure.
 */
export function readerFontSizeAdjust(
  fontFamily: ReaderFontFamily,
  xHeightOf: (family: string) => number | null = measureXHeight,
): number | null {
  const curatedId = curatedFontId(fontFamily);
  if (curatedId) {
    const kind = getCuratedFont(curatedId)?.kind;
    return kind && kind !== "cjk" ? INTER_X_HEIGHT : null;
  }
  const family = systemFontFamily(fontFamily);
  const xHeight = family ? xHeightOf(family) : null;
  return xHeight === null ? null : Number(Math.min(INTER_X_HEIGHT, xHeight * MAX_ENLARGEMENT).toFixed(3));
}
