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
const USUAL_WIDTH = USUAL_COLUMNS * (COVER_PX + GAP_PX) - GAP_PX;

export function useCoverPlaces() {
  const [grid, gridRef] = useState<HTMLElement | null>(null);
  const [width, setWidth] = useState(USUAL_WIDTH);

  useLayoutEffect(() => {
    if (!grid) return;
    const measure = () => {
      if (grid.clientWidth > 0) setWidth(grid.clientWidth);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [grid]);

  const columns = Math.max(1, Math.floor((width + GAP_PX) / (COVER_PX + GAP_PX)));
  const coverWidth = (width - (columns - 1) * GAP_PX) / columns;
  return {
    gridRef,
    columns,
    places: columns * (columns >= USUAL_COLUMNS ? 2 : 3),
    /** The height of a row of covers with the space above it. */
    rowHeight: coverWidth * 1.5 + GAP_PX,
  };
}
