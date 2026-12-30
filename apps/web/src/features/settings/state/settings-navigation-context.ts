import { createContext, useContext } from "react";
import type { CoreSettingsSectionId } from "@/state/ui";
import type { SettingsLocation, SettingsSubpageId } from "../lib/settings-navigation";

type SettingsNavigation = {
  /** The page on screen; null outside the dialog (a story, a test of one panel). */
  location: SettingsLocation | null;
  /** Open one of the section's own sub-pages, or the section itself from one. */
  open: (page: SettingsSubpageId | CoreSettingsSectionId) => void;
  /** The page one level up, on a page nested under a section; a phone's top bar carries the way back instead. */
  parent?: { label: string; onSelect: () => void };
  /** How the page comes on screen: from below what it follows, or from above. */
  motionClassName?: string;
};

/**
 * Where a settings page stands in the dialog and how it moves on from there.
 * The dialog provides it; a page rendered on its own has nowhere to go.
 */
export const SettingsNavigationContext = createContext<SettingsNavigation>({ location: null, open: () => {} });

export const useSettingsNavigation = () => useContext(SettingsNavigationContext);
