import { memo } from "react";
import { ShelfHead } from "./ShelfHead";
import { ShelfPageFrame } from "./ShelfPageFrame";
import { ShelfWall } from "./ShelfWall";

/**
 * The library page: its head and the wall of books.
 *
 * Memoized: the app keeps the shelf mounted (hidden) while another page shows,
 * and re-renders on every page switch. What the page shows comes from
 * `ShelfSourceContext`, whose value changes with the library alone, so a switch
 * back reveals the shelf without rebuilding its covers.
 */
export const LibraryWorkspace = memo(function LibraryWorkspace() {
  return (
    <ShelfPageFrame>
      <ShelfHead />
      <ShelfWall />
    </ShelfPageFrame>
  );
});
