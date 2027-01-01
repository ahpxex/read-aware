import type { AppParts } from "@/features/plugins";
import { ShelfBooks } from "./components/ShelfBooks";
import { ShelfHead } from "./components/ShelfHead";
import { ShelfPageFrame } from "./components/ShelfPageFrame";
import { ShelfWall } from "./components/ShelfWall";

/** The library page taken apart, for plugins' views to hold: the very parts `LibraryWorkspace` is made of. */
export const shelfParts: Pick<AppParts, "blocks" | "Books" | "Page"> = {
  blocks: { "shelf.head": ShelfHead, "shelf.wall": ShelfWall },
  Books: ShelfBooks,
  Page: ShelfPageFrame,
};
