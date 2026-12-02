import { ERR_DESKTOP_ONLY, ERR_UPDATE_UNAVAILABLE, type HostMaintenanceSurface } from "@read-aware/core";
import { isIOS, isMobileOS } from "./environment";

/**
 * The settings controls this device leaves out, with the code a request to
 * reveal one gets. The settings pages render from the same answer, so asking
 * for a control and seeing it cannot disagree. Null means the control exists.
 */
export function unavailableMaintenanceSurface(surface: HostMaintenanceSurface): string | null {
  // A phone keeps its library in the app sandbox; there is no folder to show.
  if (surface === "data-location" && isMobileOS()) return ERR_DESKTOP_ONLY;
  // The App Store and TestFlight update the iOS app; it has no updater of its own.
  if (surface === "updates" && isIOS()) return ERR_UPDATE_UNAVAILABLE;
  return null;
}
