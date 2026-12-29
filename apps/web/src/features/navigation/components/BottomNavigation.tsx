import { NavItem } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import type { RefObject } from "react";
import { useTranslation } from "@/i18n";
import { bottomNavNameClass, bottomNavSlotClass, type Destination } from "@/features/menus";
import type { TopNav } from "@/state/ui";
import { useContinuesBelow } from "../hooks/useContinuesBelow";
import { useHandScroll } from "../hooks/useHandScroll";

type BottomNavigationProps = {
  destinations: Destination[];
  activeTopNav: TopNav;
  onNavigate: (topNav: TopNav) => void;
  /** False while a bar of the page's own stands in its place (selected books). */
  shown: boolean;
  /** The page is one to look through (the shelf): the bar is out of its way while it is scrolled, and back at rest. */
  stepsAside: boolean;
  /** A screen keyboard is up: the bar is gone at once, and back at once, as the page is resized with it. */
  keyboardOpen: boolean;
  /** The page area the bar lies over. The bar's line shows only while something in it continues under the bar. */
  contentRef: RefObject<HTMLElement | null>;
};

/**
 * A phone's primary navigation at the bottom of the screen, within a thumb's
 * reach: the destinations' names, in the user's order. The header
 * (`PrimaryNavigation`) is the other place it can have.
 *
 * It lies over the end of the page rather than below it, so that a page keeps
 * its size, and its place, when the bar leaves and comes back.
 */
export function BottomNavigation({
  destinations,
  activeTopNav,
  onNavigate,
  shown,
  stepsAside,
  keyboardOpen,
  contentRef,
}: BottomNavigationProps) {
  const { t } = useTranslation("nav");
  const continuesBelow = useContinuesBelow(contentRef, activeTopNav);
  const scrolling = useHandScroll(contentRef, stepsAside && shown);
  const away = scrolling || !shown;
  if (destinations.length === 0) return null;

  return (
    <div
      hidden={keyboardOpen}
      inert={!shown}
      aria-hidden={!shown}
      className="pointer-events-none relative -mt-[var(--ra-bottom-nav-height)] shrink-0 overflow-hidden"
    >
      <nav
        aria-label={t("header.primaryNavigation")}
        className={cn(
          "h-[var(--ra-bottom-nav-height)] border-t bg-[var(--ra-main-surface-color)] transition-[translate,border-color,background-color] duration-200 ease-out motion-reduce:transition-none",
          // One surface with the page, as the header is.
          continuesBelow ? "border-border" : "border-transparent",
          // The keyboard's focus is never taken out of sight.
          away ? "translate-y-full has-focus-visible:translate-y-0" : "pointer-events-auto",
        )}
        style={{
          paddingBottom: "var(--ra-safe-bottom)",
          // The page's 1.5rem margin, less half the 1rem between a shelf's
          // columns: three destinations stand centered below three covers.
          paddingLeft: "calc(1rem + var(--ra-safe-left))",
          paddingRight: "calc(1rem + var(--ra-safe-right))",
        }}
      >
        <ul className="flex h-12">
          {destinations.map((destination) => {
            const active = destination.topNav === activeTopNav;
            return (
              <li key={destination.id} className={bottomNavSlotClass(destinations.length)}>
                <NavItem
                  active={active}
                  disabled={!destination.enabled}
                  onClick={() => onNavigate(destination.topNav)}
                  className={cn("-mb-0 h-full w-full truncate px-1 pb-0", bottomNavNameClass(active))}
                >
                  {destination.label}
                </NavItem>
              </li>
            );
          })}
        </ul>
      </nav>
    </div>
  );
}
