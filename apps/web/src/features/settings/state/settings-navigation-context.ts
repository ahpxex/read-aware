import { createContext, useContext } from "react";
import type { CoreSettingsSectionId } from "@/state/ui";
import type { AppearanceTab, SettingsLocation, SettingsSubpageId } from "../lib/settings-navigation";

type SettingsNavigation = {
  /** The page on screen; null outside the dialog (a story, a test of one panel). */
  location: SettingsLocation | null;
  /** The tab the page was opened on, where a link asked for one. */
  tab?: AppearanceTab;
  /** Open one of the section's own sub-pages, or a section; Reading on a tab of its own. */
  open: (page: SettingsSubpageId | CoreSettingsSectionId, tab?: AppearanceTab) => void;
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
