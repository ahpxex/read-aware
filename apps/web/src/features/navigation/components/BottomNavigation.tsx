import { Collapse, NavItem } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import type { Destination } from "@/features/menus";
import type { TopNav } from "@/state/ui";
import { splitBottomNav } from "../lib/bottom-nav";

/** The bar's icons, a step larger than the header's: they are what a thumb aims at. */
const ICON_SIZE = 22;

type BottomNavigationProps = {
  destinations: Destination[];
  activeTopNav: TopNav;
  onNavigate: (topNav: TopNav) => void;
  /** False while a bar of the page's own stands in its place (selected books). */
  shown: boolean;
  /** A screen keyboard is up: the bar is gone at once, and back at once, as the page is resized with it. */
  keyboardOpen: boolean;
};

/**
 * A phone's primary navigation at the bottom of the screen, within a thumb's
 * reach: an icon and a name for each destination, in the user's order. The
 * header's row of words (`PrimaryNavigation`) is the other place it can have.
 */
export function BottomNavigation({
  destinations,
  activeTopNav,
  onNavigate,
  shown,
  keyboardOpen,
}: BottomNavigationProps) {
  const { t } = useTranslation("nav");
  const items = splitBottomNav(destinations, activeTopNav).shown;
  if (items.length === 0) return null;

  return (
    <div hidden={keyboardOpen} className="shrink-0">
      <Collapse open={shown}>
        <nav
          aria-label={t("header.primaryNavigation")}
          className="border-t border-border bg-[var(--ra-main-surface-color)]"
          style={{
            paddingBottom: "var(--ra-safe-bottom)",
            paddingLeft: "max(0.5rem, var(--ra-safe-left))",
            paddingRight: "max(0.5rem, var(--ra-safe-right))",
          }}
        >
          <ul className="grid h-13" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
            {items.map((destination) => {
              const active = destination.topNav === activeTopNav;
              return (
                <li key={destination.id} className="min-w-0">
                  <NavItem
                    active={active}
                    disabled={!destination.enabled}
                    icon={destination.icon(ICON_SIZE, active)}
                    onClick={() => onNavigate(destination.topNav)}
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
