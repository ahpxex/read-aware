import { useSyncExternalStore } from "react";
import { getTextServices, subscribeTextServices, type TextServices } from "../platform/text-services";

/** What the operating system offers for selected text (see platform/text-services). */
export function useTextServices(): TextServices {
  return useSyncExternalStore(subscribeTextServices, getTextServices, getTextServices);
}
