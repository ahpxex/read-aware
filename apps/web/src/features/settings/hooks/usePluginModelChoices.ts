/**
 * A plugin's declared model choices (llm 1.8) against the AI connection
 * settings: the active provider, the app model each choice follows, and the
 * user's pick under that provider. Follows every change to the connection
 * record, whether made here, in Settings → AI, or by a sync pull, including a
 * save the store refuses and rolls back: the snapshot it renders from is the
 * store's, so it re-renders on each change of it, not only on durable commits.
 */
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useToast } from "@read-aware/ui";
import { describeError, useTranslation } from "@/i18n";
import { localKV, onLocalKVChange } from "@/platform/local-store";
import { createLogger } from "@/platform/logger";
import {
  AI_CONFIG_KEY,
  getAIConfig,
  getPluginModel,
  getStoredProviderSettings,
  savePluginModel,
  type AIProvider,
} from "@/features/ai";

const log = createLogger("plugin-model-choices");

function subscribe(onChange: () => void): () => void {
  return onLocalKVChange((key) => {
    if (key === AI_CONFIG_KEY) onChange();
  });
}
const readRecord = () => localKV.getItem(AI_CONFIG_KEY);

export type PluginModelChoices = {
  /** Null until AI is set up: a pick belongs to a provider. */
  provider: AIProvider | null;
  /** The app model a role names under the active provider. */
  roleModel(role: "fast" | "smart"): string;
  /** The user's pick for a choice, or undefined while it follows its role. */
  pick(choiceId: string): string | undefined;
  /** Picks a model for a choice, or with null returns it to its role. */
  choose(choiceId: string, modelId: string | null): void;
};

export function usePluginModelChoices(pluginId: string): PluginModelChoices {
  const { t } = useTranslation("plugins");
  const { toast } = useToast();
  // The record's text is the snapshot; everything below derives from it.
  const record = useSyncExternalStore(subscribe, readRecord, readRecord);
  const state = useMemo(() => {
    const provider = getAIConfig({ migrateLegacy: false })?.provider ?? null;
    const settings = provider ? getStoredProviderSettings(provider) : null;
    return { provider, settings };
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- the record text is what these reads depend on
  }, [record]);
  const choose = useCallback(
    (choiceId: string, modelId: string | null) => {
      if (!state.provider) return;
      try {
        savePluginModel(state.provider, pluginId, choiceId, modelId);
      } catch (error) {
        log.error("Could not save a plugin model choice", error);
        toast({
          variant: "destructive",
          title: t("settings.models.saveFailed"),
          description: describeError(error).body,
        });
      }
    },
    [pluginId, state.provider, t, toast],
  );
  return {
    provider: state.provider,
    roleModel: (role) => (role === "fast" ? state.settings?.fastModel : state.settings?.model) ?? "",
    pick: (choiceId) => (state.provider ? getPluginModel(state.provider, pluginId, choiceId) : undefined),
    choose,
  };
}
