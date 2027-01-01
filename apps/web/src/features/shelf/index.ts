/**
 * The shelf feature's public surface for other features (see the
 * `features-via-public-index` dependency rule). Only what another feature
 * legitimately shares is exported here.
 */

// The library workspace asks which collection a book from its action menu goes into.
export { AddToCollectionDialog } from "./components/AddToCollectionDialog";

// Where a book is shown by its cover, one without a picture looks as it does on the shelf.
export { BookCoverPlaceholder } from "./components/BookCoverPlaceholder";
export { coverSurface } from "./lib/cover-surface";

// The library workspace divides its shelf, and puts words under its books, as plugins would have it.
export { useBookWords } from "./hooks/useBookWords";
export { useShelfFacets } from "./hooks/useShelfFacets";
export { filterBooks, filterFacets, isFiltered } from "./lib/shelf-filter";

// What a page that shows books is looking at, for the page and the header over it.
export {
  shelfPagesAtom,
  shelfScope,
  type ShelfFilter,
  type ShelfNarrowing,
  type ShelfScope,
} from "./state/shelf-scope";
export { isPluginShelfKey, ownLayout, type ShelfView } from "./lib/shelf-view";

// The library page is put together from these.
export { Shelf, SHELF_GRID, type CoverSize } from "./components/Shelf";
export { BooksRemoveDialog } from "./components/BookDialogs";
export { CollectionHeader } from "./components/CollectionHeader";
export { NewCollectionDialog } from "./components/NewCollectionDialog";
export { ShelfDragDock } from "./components/ShelfDragDock";
export { ShelfSelectionToolbar } from "./components/ShelfSelectionToolbar";
export { useShelfBookDrag } from "./hooks/useShelfBookDrag";
export { useShelfSelection } from "./hooks/useShelfSelection";
export { deriveShelfView, type ShelfCollection } from "./lib/derive-shelf-view";
// A drag of books within the shelf is no import.
export { dragCarriesBooks } from "./lib/book-drag";
