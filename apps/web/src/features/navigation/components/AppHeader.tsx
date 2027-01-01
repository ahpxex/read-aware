import { Fragment, type ReactNode, type RefObject } from "react";
import { useAtom, useAtomValue } from "jotai";
import { CaretLeft, MagnifyingGlass } from "@phosphor-icons/react";
import { IconButton, Tooltip } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { usePhoneViewport } from "@read-aware/ui/media";
import { useTranslation } from "@/i18n";
import { desktopChromeKind, type DesktopChromeKind } from "@/platform/environment";
import { shelfPagesAtom, shelfScope } from "@/features/shelf";
import type { TopNav } from "@/state/ui";
import { MenuOverflow, type BarPlacement, type MenuOverflowAction, type MenuOverflowEntry } from "@/features/menus";
import { useHeaderClusterCapacity } from "../hooks/useHeaderClusterCapacity";
import { useScrolledUnder } from "../hooks/useScrolledUnder";
import { usePrimaryDestinations } from "../hooks/usePrimaryDestinations";
import { headerIconButtonClass, useShelfHeaderEntries } from "../hooks/useShelfHeaderEntries";
import { useSearchButtonFocus } from "../hooks/useSearchButtonFocus";
import {
  headerMenuGroups,
  type HeaderActionEntry,
  type HeaderPageSearch,
  type HeaderViewControl,
} from "../lib/header-actions";
import { PrimaryNavigation } from "./PrimaryNavigation";
import { PageTitleSlot } from "./PageTitle";
import { WindowCaptionControls } from "./WindowCaptionControls";

type AppHeaderProps = {
  activeTopNav: TopNav;
  isImporting: boolean;
  onImport: () => void;
  /** Import every book below a picked folder. */
  onImportFolder: () => void;
  onOpenSettings: () => void;
  onOpenSearch: () => void;
  /** With the navigation at the bottom: the page's own search, which the search icon opens instead of the app's. */
  pageSearch?: HeaderPageSearch;
  /** With the navigation at the bottom: the page finds its own things from its title, so the app's search is only in the dots menu. */
  searchInMenu?: boolean;
  onTopNavChange: (topNav: TopNav) => void;
  /** Quiet status/action rendered beside the native window controls. */
  leadingStatus?: ReactNode;
  /** Optional context-specific control (e.g. the shelf view menu) shown in the
   *  cluster, or as a full-width row when it sits in the dots menu. */
  viewControl?: HeaderViewControl;
  /** The surface's fixed commands (the shelf's "Select books" and "Manage
   *  tags"): always in the dots menu, closing its library group — not header
   *  items, so the Menus editor never offers them. */
  moreCommands?: MenuOverflowAction[];
  /** The surface's own actions (the Agent page's conversation controls),
   *  shown ahead of the user-arranged shelf items. Atomized so narrow
   *  windows collapse the cluster one icon at a time into the dots menu —
   *  shelf items first — never squeezing the primary navigation; on phones
   *  they render before that menu. */
  actions?: HeaderActionEntry[];
  /**
   * Which window chrome the shell draws. Defaults to the running platform's.
   * On frameless Windows/Linux ("custom") the caption controls own the
   * top-right, so the utility cluster moves to the LEFT.
   */
  chrome?: DesktopChromeKind;
  /** The page area right below the header. On phones the header's line shows
   *  only while something in it has scrolled under the header. */
  contentRef?: RefObject<HTMLElement | null>;
  /** "bottom" on a phone whose primary navigation is a bar of its own
   *  (`BottomNavigation`): the header then names the page instead. */
  navigationPlacement?: BarPlacement;
};

/**
 * A single, draggable top bar. The center (on phones, the start) holds the user-arranged primary
 * destinations (Settings → Customize, `primaryNav` surface — Library, Agent
 * and Notes by default); contextual and utility actions — and the pages the
 * navigation does not hold — stay at the edges instead of competing with it.
 *
 * Phone widths retain the compact primary navigation and search, while the
 * rest of the utility cluster moves into one overflow menu. A phone may have
 * its navigation at the bottom instead (`navigationPlacement`): what the page
 * shows (`PageTitle`) then takes its place here, and the page's own actions have more of the row.
 */
export function AppHeader({
  activeTopNav,
  isImporting,
  onImport,
  onImportFolder,
  onOpenSettings,
  onOpenSearch,
  pageSearch,
  searchInMenu = false,
  onTopNavChange,
  leadingStatus,
  viewControl,
  moreCommands,
  actions,
  chrome = desktopChromeKind(),
  contentRef,
  navigationPlacement = "top",
}: AppHeaderProps) {
  const { t } = useTranslation("nav");
  const isPhone = usePhoneViewport();
  const contentScrolled = useScrolledUnder(isPhone ? contentRef : undefined, activeTopNav);
  // Frameless Windows/Linux: the caption controls own the top-right corner, so
  // the icon cluster moves to the LEFT (the platform-native arrangement).
  // macOS keeps it on the right, mirroring the traffic lights.
  const customChrome = chrome === "custom";
  const primaryDestinations = usePrimaryDestinations();
  const primaryTopNavs = primaryDestinations.map((destination) => destination.topNav);
  const showsBooks = useAtomValue(shelfPagesAtom).has(activeTopNav);
  const [activeCollectionId, setActiveCollectionId] = useAtom(
    shelfScope(showsBooks ? activeTopNav : "shelf").collection,
  );
  const navAtBottom = isPhone && navigationPlacement === "bottom";
  const ownSearch = navAtBottom ? pageSearch : undefined;
  const openSearch = ownSearch?.onOpen ?? onOpenSearch;
  const searching = ownSearch?.open ?? false;
  const searchButtonRef = useSearchButtonFocus(searching, activeTopNav);
  // The user-arranged shelf header: inline items and the "More" menu's rows,
  // each built once (useShelfHeaderEntries) for whichever place it lands.
  const shelfEntries = useShelfHeaderEntries({
    activeTopNav,
    isImporting,
    onImport,
    onImportFolder,
    onOpenSettings,
    onOpenSearch: openSearch,
    onTopNavChange,
    viewControl,
  });

  // The primary navigation is canonical: it yields width last. When the
  // window narrows, cluster ICONS collapse into the dots menu first — on
  // desktop the shelf items, then the surface's own actions; on phones the
  // inline search icon, then the surface's one inline action, and only then
  // the navigation's own tail (the current page stays).
  const actionCount = actions?.length ?? 0;
  // On phones a contextual surface keeps ONE inline action — its primary —
  // no matter how many it supplies or how much width the measurement finds:
  // the navigation owns a phone header, and a row of surface icons
  // visibly squeezes it, and as much a page's title.
  // Everything else stays reachable from the dots menu.
  const phoneActionCap = Math.min(actionCount, 1);
  const phoneSearch = !(navAtBottom && searchInMenu);
  // Desktop: the surface's actions, then the shelf items — one row that
  // collapses from its tail, so the page's own controls stay inline longest.
  const clusterEntries = [...(actions ?? []), ...shelfEntries.visible];
  const activeDestinationId =
    primaryDestinations.find((destination) => destination.topNav === activeTopNav)?.id ?? null;
  const { containerRef, fixedLeftRef, statusRef, navBoxRef, navMeasureRef, rightSpacerRef, capacity, navVisible } =
    useHeaderClusterCapacity(
      isPhone ? (phoneSearch ? 1 : 0) + phoneActionCap : clusterEntries.length,
      isPhone
        ? {
            ids: navAtBottom ? [] : primaryDestinations.map((destination) => destination.id),
            activeId: activeDestinationId,
          }
        : undefined,
    );
  // Phones: what the navigation cannot fit once the icons are gone joins the
  // dots menu, first in it — never a scroll area with no visible edge.
  const shownDestinations = navVisible
    ? primaryDestinations.filter((destination) => navVisible.includes(destination.id))
    : primaryDestinations;
  const foldedDestinations = primaryDestinations.filter((destination) => !shownDestinations.includes(destination));
  const foldedDestinationRows: MenuOverflowEntry[] = foldedDestinations.map((destination) => ({
    id: destination.id,
    label: destination.label,
    icon: destination.icon(16),
    disabled: !destination.enabled,
    run: () => onTopNavChange(destination.topNav),
  }));
  // Contextual actions collapse from the tail; on phones the search icon
  // folds FIRST (it stays reachable from the dots menu either way).
  const inlineActionCap = isPhone ? Math.min(phoneActionCap, capacity) : Math.min(actionCount, capacity);
  const inlineActionEntries = actions?.slice(0, inlineActionCap) ?? [];
  const collapsedActionEntries = (actions?.slice(inlineActionCap) ?? []).map((entry) => entry.overflow);
  // An open page search is its field; there is no icon to open it with.
  const showSearchInline = phoneSearch && capacity >= inlineActionCap + 1 && !searching;

  // An open collection reads as a pushed view. So does any surface the center
  // navigation cannot round-trip: the back button appears unless BOTH the
  // current surface and Library are visible primary destinations — the user
  // must never be stranded off the shelf.
  const inCollection = showsBooks && activeCollectionId !== null;
  const showBack =
    inCollection ||
    (activeTopNav !== "shelf" && !(primaryTopNavs.includes(activeTopNav) && primaryTopNavs.includes("shelf")));
  const backLabel = inCollection ? t("header.back.allBooks") : t("header.back.toShelf");
  const handleBack = () => {
    if (inCollection) setActiveCollectionId(null);
    else onTopNavChange("shelf");
  };

  if (isPhone) {
    const [ownRows = [], ...phoneGroups] = headerMenuGroups({
      own: collapsedActionEntries,
      // Every shelf item: the phone header keeps only search inline, never the shelf icons.
      shelf: [...shelfEntries.visible, ...shelfEntries.overflow].filter(
        (entry) => entry.id !== "core:search" || !(showSearchInline || searching),
      ),
      pages: foldedDestinationRows,
      commands: moreCommands ?? [],
    });
    return (
      <header
        className={cn(
          "relative shrink-0 border-b bg-[var(--ra-main-surface-color)] transition-colors duration-150",
          // The page and the bar are one surface; the line only tells what has scrolled under it.
          contentScrolled ? "border-border" : "border-transparent",
        )}
        // Keep the bar clear of the status bar / notch and display cutouts.
        style={{ paddingTop: "var(--ra-safe-top)" }}
      >
        <div
          // The navigation starts at the page's own margin and stays there on
          // every page, whatever the icons at the other end are; centered, it
          // moved with them. Destinations that do not fit fold into the dots
          // menu; should even the one left not fit, the navigation scrolls
          // instead of stacking.
          ref={containerRef}
          className="flex h-12 items-center gap-1.5 pr-1.5"
          // The page's 1.5rem margin, less the gap after the (often empty)
          // fixed part and the first item's own padding.
          style={{ paddingLeft: "calc(0.875rem + var(--ra-safe-left))" }}
        >
          <span ref={fixedLeftRef} className="flex shrink-0 items-center gap-1.5">
            {showBack && (
              <IconButton
                label={backLabel}
                size="sm"
                onClick={handleBack}
                className={cn(headerIconButtonClass, "shrink-0")}
                icon={<CaretLeft size={18} weight="regular" aria-hidden="true" />}
              />
            )}
            {!navAtBottom && leadingStatus}
          </span>
          {navAtBottom ? (
            // The status chips follow the title, which starts at the page's margin like the page itself.
            <div ref={navBoxRef} className="flex h-full min-w-0 flex-1 items-center gap-2 overflow-hidden">
              {/* The statistics, like a plugin's page, open with a heading of their own. */}
              <PageTitleSlot key={activeTopNav} page={activeTopNav} wide={searching} />
              <span ref={statusRef} className="flex shrink-0 items-center gap-2">
                {leadingStatus}
              </span>
            </div>
          ) : (
            <div
              ref={navBoxRef}
              className="min-w-0 max-w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
            >
              {shownDestinations.length > 0 && (
                <PrimaryNavigation
                  compact
                  destinations={shownDestinations}
                  activeTopNav={activeTopNav}
                  onNavigate={onTopNavChange}
                />
              )}
            </div>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1.5 pointer-coarse:gap-3">
            {/* Search yields to the overflow menu first; contextual actions
                collapse next, from the tail; the navigation's tail last. */}
            {showSearchInline && (
              <IconButton
                ref={searchButtonRef}
                label={ownSearch?.label ?? t("header.search")}
                size="sm"
                onClick={openSearch}
                className={cn(headerIconButtonClass, "shrink-0")}
                icon={<MagnifyingGlass size={18} weight="regular" aria-hidden="true" />}
              />
            )}
            {/* Fragments, not `display: contents` wrappers: WebKit keeps the
                room of a removed one, and the icons stay apart around it. */}
            {inlineActionEntries.map((entry) => (
              <Fragment key={entry.id}>{entry.inline}</Fragment>
            ))}
            <MenuOverflow entries={ownRows} moreGroups={phoneGroups} />
            <div
              ref={rightSpacerRef}
              aria-hidden="true"
              className="shrink-0"
              // A narrow desktop window uses this layout too — keep clear of
              // display cutouts and self-drawn caption controls.
              style={{
                width: "calc(var(--ra-safe-right) + var(--ra-window-controls-inset))",
              }}
            />
          </div>
        </div>
        {/* The full navigation at its natural width, invisible and clipped to
            nothing: what the fold is measured against (see
            useHeaderClusterCapacity), so folding never feeds back into it. A
            page's title is cut short to the room it finds, so the icons leave
            it a set width whatever it says. */}
        <div aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 h-0 w-0 overflow-hidden">
          <div ref={navMeasureRef} className="w-max">
            {navAtBottom && <div className="w-30" />}
            {!navAtBottom && primaryDestinations.length > 0 && (
              <PrimaryNavigation
                compact
                destinations={primaryDestinations}
                activeTopNav={activeTopNav}
                onNavigate={onTopNavChange}
              />
            )}
          </div>
        </div>
        <WindowCaptionControls chrome={chrome} />
      </header>
    );
  }

  // Entries past the current capacity collapse into the dots menu, ahead of
  // the shelf items of their kind the user parked there deliberately.
  const inlineEntries = clusterEntries.slice(0, capacity);
  const [ownRows = [], ...clusterGroups] = headerMenuGroups({
    own: collapsedActionEntries,
    shelf: [...shelfEntries.visible.slice(Math.max(0, capacity - actionCount)), ...shelfEntries.overflow],
    pages: [],
    commands: moreCommands ?? [],
  });

  // The utility cluster: the surface's actions and the user-arranged shelf
  // items, with a dots menu holding whatever the current width cannot show.
  const headerCluster = (
    <div className="flex items-center gap-1.5 pointer-coarse:gap-3">
      {inlineEntries.map((entry, index) => (
        // Keyed by source as well: a surface action and a shelf item are
        // separate entries even if their ids coincide.
        <Fragment key={`${index < actionCount ? "action" : "shelf"}:${entry.id}`}>{entry.inline}</Fragment>
      ))}
      <MenuOverflow entries={ownRows} moreGroups={clusterGroups} />
    </div>
  );

  return (
    <header
      className="relative shrink-0 border-b border-border bg-[var(--ra-main-surface-color)]"
      style={{ paddingTop: "var(--ra-safe-top)" }}
    >
      <div
        ref={containerRef}
        data-tauri-drag-region=""
        // Same three-track scheme as the phone layout: equal side tracks keep
        // the navigation truly centered while it stays in flow. The
        // navigation is canonical and keeps its natural width; cluster icons
        // collapse into the dots menu when the window narrows (see
        // useHeaderClusterCapacity). Window-chrome clearances (traffic
        // lights, self-drawn caption controls) live as spacers INSIDE the
        // tracks — asymmetric container padding would drag the center track
        // off the window's midline.
        className="grid h-12 grid-cols-[1fr_auto_1fr] items-center px-5"
      >
        <div data-tauri-drag-region="" className="flex items-center">
          <span ref={fixedLeftRef} className="flex items-center">
            <div
              aria-hidden="true"
              className="shrink-0"
              style={{
                // Clear the macOS traffic lights, or a tablet's or a turned
                // phone's display cutout, whenever left content renders.
                width:
                  showBack || leadingStatus
                    ? "max(0px, calc(max(var(--ra-traffic-light-inset), var(--ra-safe-left)) - 1.25rem))"
                    : 0,
              }}
            />
            {showBack && (
              <Tooltip content={backLabel} side="bottom">
                <IconButton
                  label={backLabel}
                  size="sm"
                  onClick={handleBack}
                  className={headerIconButtonClass}
                  icon={<CaretLeft size={18} weight="regular" aria-hidden="true" />}
                />
              </Tooltip>
            )}
            {leadingStatus}
          </span>
          {/* Frameless Windows/Linux: the cluster lives on the LEFT (see the
              customChrome note above); the caption controls own the right. */}
          {customChrome && headerCluster}
        </div>
        <div
          ref={navBoxRef}
          className="min-w-0 max-w-full overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {primaryDestinations.length > 0 && (
            <PrimaryNavigation
              destinations={primaryDestinations}
              activeTopNav={activeTopNav}
              onNavigate={onTopNavChange}
            />
          )}
        </div>
        <div data-tauri-drag-region="" className="flex items-center justify-end">
          {!customChrome && headerCluster}
          <div
            ref={rightSpacerRef}
            aria-hidden="true"
            className="shrink-0"
            // Clear the self-drawn caption controls on frameless platforms, and
            // a cutout or navigation bar at the window's right.
            style={{
              width: "calc(max(0px, calc(var(--ra-safe-right) - 1.25rem)) + var(--ra-window-controls-inset))",
            }}
          />
        </div>
      </div>
      <WindowCaptionControls chrome={chrome} />
    </header>
  );
}
