import { createContext, useContext, type ComponentProps } from "react";
import type { Shelf } from "@/features/shelf";
import type { LibraryBook } from "../lib/library-types";
import type { useShelfContents } from "../hooks/useShelfContents";

/** What a shelf's cards do on this page: open, menu, select, drag. */
export type ShelfCards = Omit<
  ComponentProps<typeof Shelf>,
  "sections" | "layout" | "fit" | "onNarrow" | "narrowed" | "className"
>;

/** A page that shows the shelf's books (`ShelfPageFrame`), to the parts standing on it. */
export type ShelfPage = {
  /** What the page is called in a phone's header while it shows every book; the library's is "All books". */
  title?: string;
  contents: ReturnType<typeof useShelfContents>;
  cards: ShelfCards;
  selecting: boolean;
  exitSelection: () => void;
  openCollection: (id: string | null) => void;
  /** The place has changed since the page was opened: what comes in enters as a page does. */
  moved: boolean;
  /** A part says which books it shows, for "Select all"; null when it no longer does. */
  showBooks: (part: string, books: readonly LibraryBook[] | null) => void;
};

export const ShelfPageContext = createContext<ShelfPage | null>(null);

export const useShelfPage = (): ShelfPage | null => useContext(ShelfPageContext);
