import { useAtom } from "jotai";
import { SettingsRow, Toggle } from "@read-aware/ui";
import { aiPreferencesAtom } from "@/state/ui";
import { useTranslation } from "@/i18n";
import { AIConfigPanel } from "../components/AIConfigPanel";
import { LocalApiPanel } from "../components/LocalApiPanel";
import { SearchConfigPanel } from "../components/SearchConfigPanel";
import { SettingsGroup } from "../components/SettingsGroup";
import { SettingsPage } from "../components/SettingsPage";
import { AI_FEATURE_KEYS, type AIPreferences } from "../lib/ai-preferences";

/** The features whose names leave something to say; "Translate" does not say into what. */
const FEATURES_EXPLAINED = ["defineTerm", "translate", "askConversation"] as const;

export function AIPanel() {
  const { t } = useTranslation("settings");
  const [prefs, setPrefs] = useAtom(aiPreferencesAtom);

  return (
    <SettingsPage title={t("ai.title")} description={t("ai.description")}>
      <SettingsGroup title={t("ai.connection")}>
        <AIConfigPanel />
      </SettingsGroup>
      <CompanionPreferences prefs={prefs} onChange={setPrefs} />
      <SearchConfigPanel />
      <LocalApiPanel />
    </SettingsPage>
  );
}

/** What the companion does, remembers and may see: the reader's own choices, so on the page itself. */
function CompanionPreferences({ prefs, onChange }: { prefs: AIPreferences; onChange: (next: AIPreferences) => void }) {
  const { t } = useTranslation("settings");

  return (
    <>
      <SettingsGroup title={t("ai.features.title")}>
        {AI_FEATURE_KEYS.map((key) => {
          const explained = FEATURES_EXPLAINED.find((feature) => feature === key);
          const label = t(`ai.featureList.${key}.label`);
          return (
            <SettingsRow
              key={key}
              title={label}
              hint={explained && t(`ai.featureList.${explained}.description`)}
              control={
                <Toggle
                  aria-label={label}
                  checked={prefs.features[key]}
                  onChange={(enabled) =>
                    onChange({
                      ...prefs,
                      features: { ...prefs.features, [key]: enabled },
                    })
                  }
                />
              }
            />
          );
        })}
      </SettingsGroup>

      <SettingsGroup title={t("ai.chatAndMemory")}>
        <SettingsRow
          title={t("ai.followStreaming.title")}
          hint={t("ai.followStreaming.description")}
          control={
            <Toggle
              aria-label={t("ai.followStreaming.title")}
              checked={prefs.followStreaming}
              onChange={(followStreaming) => onChange({ ...prefs, followStreaming })}
            />
          }
        />
        <SettingsRow
          title={t("ai.buildMemory.title")}
          hint={t("ai.buildMemory.description")}
          control={
            <Toggle
              aria-label={t("ai.buildMemory.title")}
              checked={prefs.buildMemory}
              onChange={(buildMemory) => onChange({ ...prefs, buildMemory })}
            />
          }
        />
      </SettingsGroup>

      <SettingsGroup title={t("ai.privacy.title")} description={t("ai.privacy.description")}>
        <SettingsRow
          title={t("ai.sendHighlightedText.title")}
          hint={t("ai.sendHighlightedText.description")}
          control={
            <Toggle
              aria-label={t("ai.sendHighlightedText.title")}
              checked={prefs.sendHighlightedText}
              onChange={(sendHighlightedText) => onChange({ ...prefs, sendHighlightedText })}
            />
          }
        />
        <SettingsRow
          title={t("ai.sendSurroundingContext.title")}
          hint={t("ai.sendSurroundingContext.description")}
          control={
            <Toggle
              aria-label={t("ai.sendSurroundingContext.title")}
              checked={prefs.sendSurroundingContext}
              onChange={(sendSurroundingContext) => onChange({ ...prefs, sendSurroundingContext })}
            />
          }
        />
      </SettingsGroup>
    </>
  );
}
