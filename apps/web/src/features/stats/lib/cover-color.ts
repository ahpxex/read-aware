/** The color a book's spine takes from its cover, and an ink that reads on it. */

export type Rgb = readonly [number, number, number];
export type SpineColor = { background: string; ink: string };

const INKS: readonly Rgb[] = [
  [28, 25, 23],
  [250, 250, 249],
];

const css = ([r, g, b]: Rgb) => `rgb(${r} ${g} ${b})`;

/**
 * The color that covers most of a picture (RGBA bytes), near shades taken
 * together. Strong colors count for more than gray: a red title on a white
 * ground leaves the spine white, a cover half red makes it red. Null for a
 * picture with nothing on it.
 */
export function dominantColor(pixels: ArrayLike<number>): Rgb | null {
  const shades = new Map<number, { weight: number; count: number; sum: [number, number, number] }>();
  for (let at = 0; at + 3 < pixels.length; at += 4) {
    if (pixels[at + 3]! < 128) continue;
    const [r, g, b] = [pixels[at]!, pixels[at + 1]!, pixels[at + 2]!];
    const key = ((r >> 5) << 6) | ((g >> 5) << 3) | (b >> 5);
    const shade = shades.get(key) ?? { weight: 0, count: 0, sum: [0, 0, 0] };
    shade.weight += 1 + (Math.max(r, g, b) - Math.min(r, g, b)) / 96;
    shade.count += 1;
    shade.sum[0] += r;
    shade.sum[1] += g;
    shade.sum[2] += b;
    shades.set(key, shade);
  }
  let most: { weight: number; count: number; sum: [number, number, number] } | null = null;
  for (const shade of shades.values()) if (!most || shade.weight > most.weight) most = shade;
  if (!most) return null;
  const { count, sum } = most;
  return [Math.round(sum[0] / count), Math.round(sum[1] / count), Math.round(sum[2] / count)];
}

function luminance(color: Rgb): number {
  const [r, g, b] = color.map((channel) => {
    const share = channel / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

export function contrast(a: Rgb, b: Rgb): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}

export function spineColor(cover: Rgb): SpineColor {
  const ink = INKS.reduce((best, candidate) => (contrast(cover, candidate) > contrast(cover, best) ? candidate : best));
  return { background: css(cover), ink: css(ink) };
}
