/**
 * Settings → AI: which model reads along, how it behaves in a chat, and what
 * else it may reach. The model and web search each have a page of their own;
 * what they hold lives here, so a form being edited or a test under way lasts
 * while the reader goes between them.
 */
import { useCallback, useEffect, useEffectEvent, useRef } from "react";
import { flushSync } from "react-dom";
import { useAtom } from "jotai";
import { WEB_PROVIDERS } from "@read-aware/agent";
import { ChoiceGroup, Plate, SettingsGroup, SettingsRow, Toggle } from "@read-aware/ui";
import { aiPreferencesAtom } from "@/state/ui";
import { useTranslation } from "@/i18n";
import { hostMaintenance } from "@/services/maintenance";
import { AIConfigPanel } from "../components/AIConfigPanel";
import { AIOpening } from "../components/AIOpening";
import { ReadingAlongPicture } from "../components/ReadingAlongPicture";
import { SearchConfigPanel } from "../components/SearchConfigPanel";
import { SettingsPage } from "../components/SettingsPage";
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

  // The rest of the app sends a reader here to test the connection, whose
  // button is on the model's page. A section request still on its way lands
  // on the overview during the first move, so the second one settles it.
  const revealTest = useEffectEvent(() => {
    flushSync(() => open("ai/model"));
    if (!testRef.current) flushSync(() => open("ai/model"));
    testRef.current?.scrollIntoView({ block: "center" });
    testRef.current?.focus({ preventScroll: true });
  });
  useEffect(() => hostMaintenance.bindSurface("ai-connection", () => revealTest()), []);

  switch (location) {
    case "ai/model":
      return (
        <SettingsPage title={t("ai.model.title")}>
          <AIConfigPanel setup={setup} testRef={leaveTestRef} />
        </SettingsPage>
      );
    case "ai/webSearch":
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
    default:
      return <AIOverview setup={setup} search={search} />;
  }
}

function AIOverview({
  setup,
  search,
}: {
  setup: ReturnType<typeof useAISetup>;
  search: ReturnType<typeof useSearchConfig>;
}) {
  const { t } = useTranslation("settings");
  const { open } = useSettingsNavigation();
  const [prefs, setPrefs] = useAtom(aiPreferencesAtom);
  const searchProvider = WEB_PROVIDERS[search.config.provider].label;

  return (
    <SettingsPage title={t("ai.title")} opening={<AIOpening setup={setup} />}>
      {/* What a model would bring, until there is one; an offer of a plan says it in words. */}
      {setup.gap && !setup.isConfigured && !setup.keyReadFailure && !setup.offer && (
        <Plate flush>
          <ReadingAlongPicture />
        </Plate>
      )}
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
    </SettingsPage>
  );
}
