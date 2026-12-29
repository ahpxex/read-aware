/**
 * How many covers the grid of the sync page has places for: two rows where it
 * is wide, three where it is a phone's width. The grid spans its column
 * whatever it holds, so measuring it never feeds back into its own answer.
 */
import { useLayoutEffect, useState } from "react";

/** The narrowest cover and the space between two, as the grid's classes have them. */
const COVER_PX = 52;
const GAP_PX = 10;
/** Before the first measurement: a settings page on a desktop. */
const USUAL_COLUMNS = 8;

export function useCoverPlaces() {
  const [grid, gridRef] = useState<HTMLElement | null>(null);
  const [columns, setColumns] = useState(USUAL_COLUMNS);

  useLayoutEffect(() => {
    if (!grid) return;
    const measure = () => {
      const width = grid.clientWidth;
      if (width > 0) setColumns(Math.max(1, Math.floor((width + GAP_PX) / (COVER_PX + GAP_PX))));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [grid]);

  return { gridRef, places: columns * (columns >= USUAL_COLUMNS ? 2 : 3) };
}
