import { getDefaultStore } from "jotai";
import type { SettingsRequest } from "@/state/settings-location";
import { settingsOpenAtom, settingsSectionRequestAtom } from "@/state/ui";

/** Opens the settings on a page, or on one of Reading's tabs. */
export function openSettingsAt(at: SettingsRequest): void {
  const store = getDefaultStore();
  store.set(settingsSectionRequestAtom, at);
  store.set(settingsOpenAtom, true);
}
