import type { Decorator } from "@storybook/react-vite";
import { useState, type ReactNode } from "react";
import {
  isSettingsSubpage,
  settingsLocationSection,
  type SettingsLocation,
} from "@/features/settings/lib/settings-navigation";
import { SettingsNavigationContext } from "@/features/settings/state/settings-navigation-context";
import { useTranslation } from "@/i18n";
import type { CoreSettingsSectionId } from "@/state/ui";

/**
 * Stands in for the settings dialog around one panel: it says which of the
 * section's pages is on screen, moves when a row opens another, and gives a
 * page under the section its way back.
 */
export function SettingsStandIn({ at, children }: { at: SettingsLocation; children: ReactNode }) {
  const [location, setLocation] = useState<SettingsLocation>(at);
  const { t } = useTranslation("settings");
  const section = settingsLocationSection(location) as CoreSettingsSectionId;
  const parent = isSettingsSubpage(location)
    ? { label: t(`sections.${section}`), onSelect: () => setLocation(section) }
    : undefined;
  return (
    <SettingsNavigationContext value={{ location, open: setLocation, parent }}>{children}</SettingsNavigationContext>
  );
}

/** The panel of the story on the settings page `at`. */
export const onSettingsPage =
  (at: SettingsLocation): Decorator =>
  (Story) => (
    <SettingsStandIn at={at}>
      <Story />
    </SettingsStandIn>
  );
