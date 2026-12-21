/**
 * The primary navigation's destinations, in the user's order, as the
 * centered switcher renders them. The header's back-button reachability
 * guard keys off this list too, and a phone header lists the ones it cannot
 * fit in its "More" menu (with their icons).
 */
import { useDestination, useMenuLayouts, type Destination } from "@/features/menus";

/** What the switcher itself needs of a destination. */
export type PrimaryDestination = Pick<Destination, "id" | "topNav" | "label" | "enabled">;

export function usePrimaryDestinations(): Destination[] {
  const layouts = useMenuLayouts();
  const describe = useDestination();
  return layouts.primaryNav.visible
    .map(describe)
    .filter((destination): destination is Destination => destination !== null);
}
