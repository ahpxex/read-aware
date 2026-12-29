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
  /** The page area right above. It fades into the bar only while something in it continues under the bar. */
  contentRef: RefObject<HTMLElement | null>;
};

/**
 * How the page fades into the bar, from the bar up. It stays close to solid for
 * most of the way: a thin veil would leave covers and lines showing through.
 */
const FADE = "linear-gradient(to top, black 15%, rgb(0 0 0 / 0.9) 40%, rgb(0 0 0 / 0.55) 68%, transparent)";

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
    <div
      hidden={keyboardOpen}
      className={cn(
        "relative shrink-0 transition-[margin] duration-200 ease-out motion-reduce:transition-none",
        shown && "-mt-[var(--ra-nav-overlap)]",
      )}
    >
      {/* One surface with the page, as the header is. The page runs on behind
          the top of the bar and dissolves just above the names, instead of
          ending at a line. An e-paper panel cannot draw a fade, and keeps the line. */}
      <div
        aria-hidden="true"
        className="absolute inset-x-0 top-[var(--ra-nav-overlap)] bottom-0 bg-[var(--ra-main-surface-color)] transition-colors duration-150"
      />
      <div
        aria-hidden="true"
        data-ra-nav-fade=""
        className={cn(
          "pointer-events-none absolute inset-x-0 top-[calc(var(--ra-nav-overlap)-1.5rem)] h-6 bg-[var(--ra-main-surface-color)] transition-[opacity,background-color] duration-200 eink:hidden",
          continuesBelow && shown ? "opacity-100" : "opacity-0",
        )}
        style={{ WebkitMaskImage: FADE, maskImage: FADE }}
      />
      <Collapse open={shown} className="relative">
        <nav
          aria-label={t("header.primaryNavigation")}
          className={cn(
            "transition-colors duration-150 eink:border-t",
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
