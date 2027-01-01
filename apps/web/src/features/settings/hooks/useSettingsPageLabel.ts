import { useCallback } from "react";
import { useMenuSurfaces } from "@/features/menus";
import { useTranslation } from "@/i18n";
import type { SettingsSubpageId } from "../lib/settings-navigation";

/** What a section's sub-page is called: in its row, over the page, and in a phone's top bar. */
export function useSettingsPageLabel(): (page: SettingsSubpageId) => string {
  const { t } = useTranslation("settings");
  const { surfaceName } = useMenuSurfaces();
  return useCallback(
    (page) => {
      switch (page) {
        case "ai/questions":
          return t("questions.title");
        case "ai/webSearch":
          return t("search.title");
        case "about/diagnostics":
          return t("about.diagnostics.more");
        case "menus/headerFooter":
          return t("menus.headerFooter.title");
        case "menus/sections":
          return t("menus.sections.title");
        case "menus/primaryNav":
          return surfaceName("primaryNav");
        case "menus/shelfHeader":
          return surfaceName("shelfHeader");
        case "menus/readerHeader":
          return surfaceName("readerHeader");
        case "menus/readerToolbar":
          return surfaceName("readerToolbar");
        case "menus/selection":
          return surfaceName("selection");
        case "menus/agentComposer":
          return surfaceName("agentComposer");
        case "menus/readerComposer":
          return surfaceName("readerComposer");
      }
    },
    [t, surfaceName],
  );
}
