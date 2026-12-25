/**
 * The navigation feature's public surface for other features (see the
 * `features-via-public-index` dependency rule).
 */

// A surface hands the app header its contextual actions in this shape.
export type { HeaderActionEntry, HeaderPageSearch, HeaderViewControl } from "./lib/header-actions";
// A page says what it shows in a phone's header, and then not again itself.
export { PageTitle } from "./components/PageTitle";
export { usePageTitleInHeader } from "./hooks/usePageTitleInHeader";
