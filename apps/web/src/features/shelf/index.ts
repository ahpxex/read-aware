/**
 * The shelf feature's public surface for other features (see the
 * `features-via-public-index` dependency rule). Only what another feature
 * legitimately shares is exported here.
 */

// The library workspace asks which collection a book from its action menu goes into.
export { AddToCollectionDialog } from "./components/AddToCollectionDialog";
