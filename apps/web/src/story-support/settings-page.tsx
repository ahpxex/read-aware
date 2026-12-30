import type { Decorator } from "@storybook/react-vite";
import { useState, type ReactNode } from "react";
import type { SettingsLocation } from "@/features/settings/lib/settings-navigation";
import { SettingsNavigationContext } from "@/features/settings/state/settings-navigation-context";

/**
 * Stands in for the settings dialog around one panel: it says which of the
 * section's pages is on screen, and moves when a row opens another. The way
 * back is the dialog's own and is not here.
 */
export function SettingsStandIn({ at, children }: { at: SettingsLocation; children: ReactNode }) {
  const [location, setLocation] = useState<SettingsLocation>(at);
  return <SettingsNavigationContext value={{ location, open: setLocation }}>{children}</SettingsNavigationContext>;
}

/** The panel of the story on the settings page `at`. */
export const onSettingsPage =
  (at: SettingsLocation): Decorator =>
  (Story) => (
    <SettingsStandIn at={at}>
      <Story />
    </SettingsStandIn>
  );
