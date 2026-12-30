import { useAtom } from "jotai";
import { ChoiceGroup, SettingsRow, Toggle } from "@read-aware/ui";
import { aiPreferencesAtom } from "@/state/ui";
import { useTranslation } from "@/i18n";
import { AIConfigPanel } from "../components/AIConfigPanel";
import { LocalApiPanel } from "../components/LocalApiPanel";
import { SearchConfigPanel } from "../components/SearchConfigPanel";
import { SettingsGroup } from "../components/SettingsGroup";
import { SettingsPage } from "../components/SettingsPage";

export function AIPanel() {
  const { t } = useTranslation("settings");
  const [prefs, setPrefs] = useAtom(aiPreferencesAtom);

  return (
    <SettingsPage title={t("ai.title")} description={t("ai.description")}>
      <SettingsGroup title={t("ai.connection")}>
        <AIConfigPanel />
      </SettingsGroup>
      <SettingsGroup title={t("ai.chatAndMemory")}>
        <ChoiceGroup
          layout="row"
          label={t("ai.followStreaming.title")}
          value={prefs.followStreaming ? "follow" : "start"}
          options={[
            { value: "start", label: t("ai.followStreaming.start") },
            { value: "follow", label: t("ai.followStreaming.follow") },
          ]}
          onChange={(view) => setPrefs({ ...prefs, followStreaming: view === "follow" })}
        />
        <SettingsRow
          title={t("ai.buildMemory.title")}
          hint={t("ai.buildMemory.description")}
          control={
            <Toggle
              aria-label={t("ai.buildMemory.title")}
              checked={prefs.buildMemory}
              onChange={(buildMemory) => setPrefs({ ...prefs, buildMemory })}
            />
          }
        />
      </SettingsGroup>
      <SearchConfigPanel />
      <LocalApiPanel />
    </SettingsPage>
  );
}
