/**
 * Settings → AI: the model that reads along, how it behaves in a chat, and what
 * else it may reach. Saved questions and web search have pages of their own;
 * what web search and the model hold lives here, so a form being edited or a test under way lasts while the
 * reader goes between them.
 */
import { useCallback, useEffect, useEffectEvent, useRef, type Ref } from "react";
import { flushSync } from "react-dom";
import { useAtom } from "jotai";
import { WEB_PROVIDERS } from "@read-aware/agent";
import { ChoiceGroup, SettingsGroup, SettingsRow, Toggle } from "@read-aware/ui";
import { aiPreferencesAtom } from "@/state/ui";
import { formatNumber, useTranslation } from "@/i18n";
import { hostMaintenance } from "@/services/maintenance";
import { AIAdvancedGroup, AIConnectionGroup } from "../components/AIConfigPanel";
import { SearchConfigPanel } from "../components/SearchConfigPanel";
import { SettingsPage } from "../components/SettingsPage";
import { useSavedQuestions } from "@/hooks/useSavedQuestions";
import { SavedQuestionsPage } from "./SavedQuestionsPage";
import { useAISetup } from "../hooks/useAISetup";
import { useSearchConfig } from "../hooks/useSearchConfig";
import { useSettingsNavigation } from "../state/settings-navigation-context";

export function AIPanel() {
  const { t } = useTranslation("settings");
  const { location, open } = useSettingsNavigation();
  const setup = useAISetup();
  const search = useSearchConfig();
  const testRef = useRef<HTMLButtonElement | null>(null);
  const leaveTestRef = useCallback((element: HTMLButtonElement | null) => {
    testRef.current = element;
  }, []);

  // The rest of the app sends a reader here to test the connection; web
  // search's page, where that button is not, gives way to the section's own.
  const revealTest = useEffectEvent(() => {
    if (!testRef.current) flushSync(() => open("ai"));
    testRef.current?.scrollIntoView({ block: "center" });
    testRef.current?.focus({ preventScroll: true });
  });
  useEffect(() => hostMaintenance.bindSurface("ai-connection", () => revealTest()), []);

  if (location === "ai/questions") return <SavedQuestionsPage />;
  if (location === "ai/webSearch")
    return (
      <SettingsPage
        title={t("search.title")}
        description={t("search.description")}
        actions={
          <Toggle
            aria-label={t("search.enabled")}
            checked={search.config.enabled}
            onChange={(enabled) => search.change({ enabled })}
          />
        }
      >
        <SearchConfigPanel state={search} />
      </SettingsPage>
    );
  return <AIOverview setup={setup} search={search} testRef={leaveTestRef} />;
}

function AIOverview({
  setup,
  search,
  testRef,
}: {
  setup: ReturnType<typeof useAISetup>;
  search: ReturnType<typeof useSearchConfig>;
  testRef: Ref<HTMLButtonElement>;
}) {
  const { t } = useTranslation("settings");
  const { open } = useSettingsNavigation();
  const [prefs, setPrefs] = useAtom(aiPreferencesAtom);
  const questions = useSavedQuestions();
  const searchProvider = WEB_PROVIDERS[search.config.provider].label;

  return (
    <SettingsPage title={t("ai.title")}>
      <AIConnectionGroup setup={setup} testRef={testRef} />
      <SettingsGroup title={t("ai.chat")}>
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
          title={t("questions.title")}
          hint={t("questions.description")}
          control={questions.length > 0 ? formatNumber(questions.length) : t("questions.none")}
          opens={{ onClick: () => open("ai/questions"), "data-settings-page": "ai/questions" }}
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
        <SettingsRow
          title={t("search.title")}
          hint={t("search.description")}
          control={
            !search.config.enabled
              ? t("search.off")
              : search.config.apiKey.trim()
                ? searchProvider
                : t("search.withoutKey", { provider: searchProvider })
          }
          opens={{ onClick: () => open("ai/webSearch"), "data-settings-page": "ai/webSearch" }}
        />
      </SettingsGroup>
      <AIAdvancedGroup setup={setup} />
    </SettingsPage>
  );
}
