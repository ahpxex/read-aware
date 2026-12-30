/**
 * The menus feature's public surface for other features (see the
 * `features-via-public-index` dependency rule). Only what another feature
 * legitimately shares is exported here.
 */

// Settings → Customize embeds the header/footer strip arrangement editor.
export { HeaderFooterEditor, HeaderFooterReset, HeaderFooterSummary } from "./components/HeaderFooterEditor";
export { MenuSurfaceEditor } from "./components/MenuSurfaceEditor";
export { MenuSurfaceReset } from "./components/MenuSurfaceReset";
export { MenuSurfaceSummary } from "./components/MenuSurfaceSummary";
export { ShelfBarsPicture } from "./components/ShelfBarsPicture";

// Settings → Menus offers, and a phone's shell and reader follow, where their bars sit.
export { BarPlacementChoice } from "./components/BarPlacementChoice";
export { usePrimaryNavPlacement, usePrimaryNavPlacementOffered } from "./hooks/usePrimaryNavPlacement";
export { bottomNavNameClass, bottomNavSlotClass } from "./lib/bottom-nav-slots";
export { readerToolbarPlacementAtom, type BarPlacement } from "./state/bar-placement";

// The app header renders the primary navigation and the shelf header from
// the resolved layouts, and shares the generic dots menu.
export {
  FINGER_SIZE,
  MenuOverflow,
  menuOverflowRowClass,
  type MenuOverflowAction,
  type MenuOverflowEntry,
} from "./components/MenuOverflow";
export { useMenuCatalog, useMenuLayouts } from "./hooks/useMenuLayouts";
// Settings → Customize lists the surfaces this device has.
export { useMenuSurfaces } from "./hooks/useMenuSurfaces";
// Pages are described once for the navigation, the shelf header and the
// command palette's "Go to" section.
export { useDestination, useDestinations, type Destination } from "./hooks/useDestinations";
export { holdsQuestions, isPluginPage } from "./lib/menu-catalog";
export { CORE_DESTINATIONS, coreDestination, type CoreDestinationMeta } from "./lib/menu-registry";
// The bar over selected words shows and names the built-in selection actions.
export { CORE_MENU_ITEMS, coreMenuMeta, READING_AI_MENU_ITEMS } from "./lib/menu-registry";
export { pluginMenuId, questionMenuId } from "./state/menu-config";
// The reader's selection menus place the system text actions (Look up, Share,
// installed text apps) by the same user-owned layout as every other item.
export { CORE_OVERFLOW_DEFAULTS, menuConfigAtom, resolveSurfaceLayout, textAppMenuId } from "./state/menu-config";
// A chat's message field shows its own surface.
export { COMPOSER_IMAGE_ID, composerLayout } from "./state/menu-config";
