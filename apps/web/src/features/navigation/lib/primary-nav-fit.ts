/**
 * Which primary destinations a phone header can show in `available` pixels.
 *
 * The switcher folds from its tail into the "More" menu once the utility icons
 * have already yielded, but the page you are on stays visible: if it would
 * fold, it takes the last slot that still fits, so the header always shows
 * where you are. At least one item always shows, even if it must clip.
 *
 * @param widths natural width of each item, in the user's order
 * @param gap width between two neighbouring items (separator and spacing)
 * @param activeIndex the current page's index, or -1 when it is not a primary destination
 * @returns indices of the items to show, in their original order
 */
export function fitPrimaryNav(
  widths: readonly number[],
  gap: number,
  available: number,
  activeIndex: number,
): number[] {
  const all = widths.map((_, index) => index);
  if (widths.length === 0) return all;
  const prefix = (count: number) =>
    count === 0 ? 0 : widths.slice(0, count).reduce((sum, width) => sum + width, 0) + (count - 1) * gap;
  if (prefix(widths.length) <= available) return all;

  let fits = 0;
  while (fits < widths.length && prefix(fits + 1) <= available) fits += 1;
  fits = Math.max(1, fits);
  if (activeIndex < fits) return all.slice(0, fits);

  // The current page would fold: keep the longest prefix that leaves room for it.
  const active = widths[activeIndex] ?? 0;
  let lead = 0;
  while (lead < activeIndex && prefix(lead + 1) + gap + active <= available) lead += 1;
  return [...all.slice(0, lead), activeIndex];
}
