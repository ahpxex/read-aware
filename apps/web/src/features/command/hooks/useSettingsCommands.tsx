import { useMemo } from "react";
import { GearSix } from "@phosphor-icons/react";
import { openSettingsAt, useSettingsEntries } from "@/features/settings";
import { useTranslation } from "@/i18n";
import type { CommandItem } from "../lib/build-commands";

/** Every page and row of the settings, the plugins' own among them, each opening the page it is on. */
export function useSettingsCommands(): CommandItem[] {
  const { t } = useTranslation("command");
  const entries = useSettingsEntries();
  return useMemo(() => {
    const settings = t("groups.settings");
    return entries.map(
      ({ id, label, words, page, at }): CommandItem => ({
        id: `setting-${id}`,
        kind: "setting",
        group: "settings",
        title: label,
        subtitle: page ? `${settings} · ${page}` : settings,
        keywords: words,
        icon: <GearSix size={16} weight="regular" aria-hidden="true" />,
        perform: () => openSettingsAt(at),
      }),
    );
  }, [entries, t]);
}
