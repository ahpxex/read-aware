import { Collapse, NavItem } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import type { RefObject } from "react";
import { useTranslation } from "@/i18n";
import { bottomNavNameClass, bottomNavSlotClass, type Destination } from "@/features/menus";
import type { TopNav } from "@/state/ui";
import { useContinuesBelow } from "../hooks/useContinuesBelow";

type BottomNavigationProps = {
  destinations: Destination[];
  activeTopNav: TopNav;
  onNavigate: (topNav: TopNav) => void;
  /** False while a bar of the page's own stands in its place (selected books). */
  shown: boolean;
  /** A screen keyboard is up: the bar is gone at once, and back at once, as the page is resized with it. */
  keyboardOpen: boolean;
  /** The page area right above. The bar's line shows only while something in it continues under the bar. */
  contentRef: RefObject<HTMLElement | null>;
};

/**
 * A phone's primary navigation at the bottom of the screen, within a thumb's
 * reach: the destinations' names, in the user's order. The header
 * (`PrimaryNavigation`) is the other place it can have.
 */
export function BottomNavigation({
  destinations,
  activeTopNav,
  onNavigate,
  shown,
  keyboardOpen,
  contentRef,
}: BottomNavigationProps) {
  const { t } = useTranslation("nav");
  const continuesBelow = useContinuesBelow(contentRef, activeTopNav);
  if (destinations.length === 0) return null;

  return (
    <div hidden={keyboardOpen} className="shrink-0">
      <Collapse open={shown}>
        <nav
          aria-label={t("header.primaryNavigation")}
          className={cn(
            "border-t bg-[var(--ra-main-surface-color)] transition-colors duration-150",
            // One surface with the page, as the header is.
            continuesBelow ? "border-border" : "border-transparent",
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
      </Collapse>
    </div>
  );
}
