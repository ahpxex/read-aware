import { useMemo } from "react";
import { useAtomValue } from "jotai";
import { WORKSPACE_SETTINGS_SECTIONS } from "@read-aware/core";
import { useMenuSurfaces } from "@/features/menus";
import { installedPluginsAtom } from "@/features/plugins";
import { useTranslation } from "@/i18n";
import { contributionText, pluginDisplayName } from "@/i18n/plugin-text";
import { isMobileOS } from "@/platform/environment";
import type { CoreSettingsSectionId } from "@/state/ui";
import type { SettingsRequest } from "@/state/settings-location";
import { OWN_SETTINGS } from "../lib/settings-entries";
import { isSettingsSubpage, SETTINGS_SUBPAGES, settingsLocationSection } from "../lib/settings-navigation";
import { useSettingsPageLabel } from "./useSettingsPageLabel";

/** A page of the settings, or a row of one, by the name the reader sees there. */
export type SettingsEntry = {
  id: string;
  label: string;
  /** What else it may be looked for as. */
  words?: string;
  /** The page a row is on, and the page above a sub-page; nothing for a page of the first level. */
  page?: string;
  at: SettingsRequest;
};

/** Everything that can be set, in the order of the pages: each page, its rows, then the plugins' own. */
export function useSettingsEntries(): SettingsEntry[] {
  const { t } = useTranslation(["settings", "reader"]);
  const subpageLabel = useSettingsPageLabel();
  const { surfaces } = useMenuSurfaces();
  const plugins = useAtomValue(installedPluginsAtom);
  return useMemo(() => {
    const sectionLabel = (section: CoreSettingsSectionId) => t(`settings:sections.${section}`);
    const pageLabel = (at: SettingsRequest) => {
      const page = typeof at === "string" ? at : at.page;
      return isSettingsSubpage(page)
        ? subpageLabel(page)
        : sectionLabel(settingsLocationSection(page) as CoreSettingsSectionId);
    };
    // A device offers only the bars it shows.
    const barsNotHere: readonly string[] = (["readerHeader", "readerToolbar"] as const).filter(
      (bar) => !surfaces.includes(bar),
    );
    const own = WORKSPACE_SETTINGS_SECTIONS.flatMap((section): SettingsEntry[] => {
      // Reminders are a plugin's page; a phone has no keyboard to set.
      if (section === "reminders" || (section === "shortcuts" && isMobileOS())) return [];
      const subpages = (
        section in SETTINGS_SUBPAGES ? SETTINGS_SUBPAGES[section as keyof typeof SETTINGS_SUBPAGES] : []
      ).filter((name) => !barsNotHere.includes(name));
      return [
        { id: section, label: sectionLabel(section), at: section },
        ...subpages.map((name): SettingsEntry => {
          const at = `${section}/${name}` as SettingsRequest;
          return { id: `${section}/${name}`, label: pageLabel(at), page: sectionLabel(section), at };
        }),
      ];
    });
    const rows = OWN_SETTINGS.filter((row) => row.here?.() ?? true).map(
      ({ label, words, at }): SettingsEntry => ({
        id: label,
        label: t(label),
        words: words && t(words),
        page: pageLabel(at),
        at,
      }),
    );
    const ofPlugins = plugins.flatMap(({ manifest }): SettingsEntry[] => {
      const at = `plugin:${manifest.id}` as const;
      const name = pluginDisplayName(manifest);
      return [
        { id: at, label: name, page: sectionLabel("plugins"), at },
        ...(manifest.settings ?? []).map(
          (field): SettingsEntry => ({ id: `${at}:${field.id}`, label: contributionText(field.label), page: name, at }),
        ),
      ];
    });
    return [...own, ...rows, ...ofPlugins];
  }, [plugins, subpageLabel, surfaces, t]);
}
