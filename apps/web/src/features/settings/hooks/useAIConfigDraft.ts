import { useState } from "react";
import { useReactiveSetting } from "@/hooks/useReactiveSetting";
import {
  clearAIConfig,
  getAIConfig,
  getStoredApiKey,
  getStoredProviderSettings,
  saveAIConfig,
  type AIProvider,
} from "@/features/ai/lib/ai-config";
import {
  aiConfigDraft,
  aiConfigDraftProblems,
  aiConfigFromDraft,
  emptyAIConfigDraft,
  type AIConfigDraft,
} from "../lib/ai-config-draft";

type DraftPatch = Partial<AIConfigDraft> | ((draft: AIConfigDraft) => Partial<AIConfigDraft>);

/**
 * The AI settings form: one draft of the stored configuration, written
 * through after each edit (debounced; blur, page-hide and unmount flush it).
 */
export function useAIConfigDraft() {
  const [initial] = useState(() => getAIConfig());
  const [draft, setDraft] = useState(() => aiConfigDraft(initial));
  const [isConfigured, setIsConfigured] = useState(initial !== null);
  const [revision, setRevision] = useState(0);
  const config = aiConfigFromDraft(draft);
  const problems = aiConfigDraftProblems(draft);
  const { flush, discardPending } = useReactiveSetting({
    value: config,
    revision,
    persist: saveAIConfig,
    enabled: !problems.invalidCustomMaxOutputTokens && !problems.invalidSeparateFastModel,
  });

  const edit = (patch: DraftPatch) => {
    setDraft((current) => ({ ...current, ...(typeof patch === "function" ? patch(current) : patch) }));
    setRevision((current) => current + 1);
    setIsConfigured(true);
  };

  // Switching provider swaps in that provider's OWN remembered settings —
  // its credential slot, its last-saved model tiers (defaults when never
  // saved), its custom endpoint. Nothing of another provider's setup leaks
  // across or gets clobbered. Done in the change handler (not an effect) so
  // loading a saved config on mount doesn't overwrite the stored choices.
  const changeProvider = (provider: AIProvider) => {
    flush();
    edit(aiConfigDraft({ provider, apiKey: getStoredApiKey(provider), ...getStoredProviderSettings(provider) }));
  };

  const clear = () => {
    discardPending();
    clearAIConfig();
    setDraft((current) => emptyAIConfigDraft(current.provider));
    setIsConfigured(false);
  };

  return { draft, config, ...problems, isConfigured, edit, changeProvider, clear, flush };
}
