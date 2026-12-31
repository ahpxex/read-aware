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
export { useShelfFacet } from "./hooks/useShelfFacet";
