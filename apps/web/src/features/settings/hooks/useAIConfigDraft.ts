import { useEffect, useReducer, useRef, useState } from "react";
import { useReactiveSetting } from "@/hooks/useReactiveSetting";
import { onAppEvent } from "@/platform/app-events";
import { onLocalKVChange } from "@/platform/local-store";
import { onSecretCommit, rereadSecrets } from "@/platform/secret-store";
import {
  AI_CONFIG_KEY,
  apiKeyReadFailure,
  asStoredAIConfig,
  clearAIConfig,
  getAIConfig,
  getStoredApiKey,
  getStoredProviderSettings,
  saveAIConfig,
  type AIConfig,
  type AIProvider,
} from "@/features/ai";
import {
  aiConfigDraft,
  aiConfigDraftProblems,
  aiConfigFromDraft,
  emptyAIConfigDraft,
  mergeStoredAIConfig,
  type AIConfigDraft,
} from "../lib/ai-config-draft";

type DraftPatch = Partial<AIConfigDraft> | ((draft: AIConfigDraft) => Partial<AIConfigDraft>);

/**
 * The AI settings form: one draft of the stored configuration, written
 * through after each edit (debounced; blur, page-hide and unmount flush it),
 * and following the store when it changes under the form.
 */
export function useAIConfigDraft() {
  const [initial] = useState(() => getAIConfig());
  const [draft, setDraft] = useState(() => aiConfigDraft(initial));
  const [isConfigured, setIsConfigured] = useState(initial !== null);
  const [revision, setRevision] = useState(0);
  /** The stored configuration the draft last agreed with: read, or written by the form. */
  const stored = useRef(initial);
  /** True while the form's own write runs; its synchronous notices are its own. */
  const writing = useRef(false);
  const write = (intended: AIConfig | null, run: () => void) => {
    stored.current = intended;
    writing.current = true;
    try {
      run();
    } finally {
      writing.current = false;
    }
  };
  const config = aiConfigFromDraft(draft);
  const problems = aiConfigDraftProblems(draft);
  const { flush, discardPending } = useReactiveSetting({
    value: config,
    revision,
    persist: (value) => write(asStoredAIConfig(value), () => saveAIConfig(value)),
    enabled: !problems.invalidCustomMaxOutputTokens && !problems.invalidSeparateFastModel,
  });

  // Follow the store: a save it refused (the optimistic value rolled back), a
  // sync pull or the `ra` CLI. Fields it changed since the draft last agreed
  // with it take the stored value; the reader's other edits stay. The form
  // records what it writes as it writes it, so its own saves, and their
  // commits arriving later, change nothing here. A refused key write has no
  // change notice of its own, only the failure report that follows its
  // rollback.
  useEffect(() => {
    const follow = () => {
      if (writing.current) return;
      const next = getAIConfig({ migrateLegacy: false });
      const known = stored.current;
      stored.current = next;
      setDraft((current) => mergeStoredAIConfig(current, known, next));
      if (next !== null) setIsConfigured(true);
      else if (known !== null) setIsConfigured(false);
    };
    const stopConfig = onLocalKVChange((key) => {
      if (key === AI_CONFIG_KEY) follow();
    });
    const stopKeys = onSecretCommit((key) => {
      if (key.startsWith("ai-api-key")) follow();
    });
    const stopFailures = onAppEvent("local-write-failed", ({ kind }) => {
      if (kind === "secret") follow();
    });
    return () => {
      stopConfig();
      stopKeys();
      stopFailures();
    };
  }, []);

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

  // A saved key the store could not read at launch reads as empty: the form
  // says so rather than passing the field off as no key, and can ask again.
  // A key a re-read finds arrives like any other stored change (`follow`);
  // one it still cannot read is looked up again after it.
  const [, keyReread] = useReducer((count: number) => count + 1, 0);
  const keyReadFailure = draft.provider === "readaware" ? null : apiKeyReadFailure(draft.provider);
  const retryKeyRead = async () => {
    await rereadSecrets();
    keyReread();
  };

  const clear = () => {
    discardPending();
    write(null, () => clearAIConfig());
    setDraft((current) => emptyAIConfigDraft(current.provider));
    setIsConfigured(false);
  };

  return {
    draft,
    config,
    ...problems,
    isConfigured,
    keyReadFailure,
    retryKeyRead,
    edit,
    changeProvider,
    clear,
    flush,
  };
}
