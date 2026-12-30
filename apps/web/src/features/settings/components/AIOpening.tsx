import { Button } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import { PROVIDER_LABELS } from "@/features/ai";
import { useBuiltInAIUsage } from "../hooks/useBuiltInAIUsage";
import type { AISetup, AISetupGap } from "../hooks/useAISetup";
import { useSettingsNavigation } from "../state/settings-navigation-context";
import { BuiltInAIOffer } from "./BuiltInAIOffer";
import { SettingsOpening } from "./SettingsOpening";

/** The head of the AI page: which model reads along with the reader, or what it still takes. */
export function AIOpening({ setup }: { setup: AISetup }) {
  const { t } = useTranslation("settings");
  const { open } = useSettingsNavigation();
  const usage = useBuiltInAIUsage(setup.account);
  const { draft, gap, keyReadFailure } = setup;
  const provider = PROVIDER_LABELS[draft.provider];
  const missing: Record<AISetupGap, string> = {
    account: t("aiConfig.readaware.notConnected"),
    plan: t("aiConfig.readaware.requiresPaid"),
    address: t("ai.opening.missing", { provider, what: t("aiConfig.customBaseUrl.label") }),
    key: t("ai.opening.missing", { provider, what: t("aiConfig.apiKey.label") }),
    model: t("ai.opening.missing", { provider, what: t("aiConfig.model") }),
    value: t("ai.opening.missing", { provider, what: t("aiConfig.advancedSettings") }),
  };
  const says = keyReadFailure
    ? t("ai.opening.unreadable")
    : gap
      ? t("ai.opening.none")
      : t("ai.opening.connected", { name: draft.provider === "custom" ? draft.model : provider });
  const means = keyReadFailure
    ? describeError(keyReadFailure).body
    : gap
      ? setup.isConfigured
        ? missing[gap]
        : t("ai.description")
      : draft.provider === "readaware"
        ? [draft.model, usage].filter(Boolean).join(" · ")
        : `${draft.provider === "custom" ? draft.customBaseUrl : draft.model} · ${t("ai.opening.keyStays")}`;
  return (
    <SettingsOpening
      says={says}
      means={means}
      control={
        <Button
          size="xs"
          variant={gap ? "solid" : "outline"}
          data-settings-page="ai/model"
          onClick={() => open("ai/model")}
        >
          {t(gap ? "ai.opening.connect" : "ai.opening.change")}
        </Button>
      }
    >
      {setup.offer && (
        <div className="mt-4">
          <BuiltInAIOffer setup={setup} />
        </div>
      )}
    </SettingsOpening>
  );
}
