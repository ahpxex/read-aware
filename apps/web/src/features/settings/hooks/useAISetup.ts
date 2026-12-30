import { usePlanPurchase } from "./usePlanPurchase";
import { useAIConfigDraft } from "./useAIConfigDraft";
import { useAIConnectionTest } from "./useAIConnectionTest";
import { useSyncAccountInfo } from "./useSyncAccountInfo";
import { useSyncConnection } from "./useSyncConnection";
import { purchaseChannel } from "@/platform/purchase-channel";
import type { AIConfigDraft } from "../lib/ai-config-draft";
import { planOffer } from "../lib/plan-value";

/** What the setup still lacks before a model can answer. */
export type AISetupGap = "account" | "plan" | "address" | "key" | "model" | "value";

/**
 * The model the companion talks with: the form that sets it up, the test of
 * its connection, and what the ReadAware account brings to it. The AI section
 * holds it, so its groups speak of one setup and it lasts while web search's
 * page is open.
 */
export function useAISetup() {
  const form = useAIConfigDraft();
  const { provider, apiKey, model, customBaseUrl } = form.draft;

  // The ReadAware subscription rides the sync account: the page reads its
  // tier + credits to render an honest status line, but the relay is the
  // enforcement point either way — offline the page lets the attempt through
  // and the proxy answers. A plugin transport has no ReadAware account.
  const sync = useSyncConnection();
  const accountConnected = sync.connected && sync.connectedTransport === null;
  // A key the store could not read is not "no key of your own".
  const withoutOwnKey = provider !== "readaware" && !apiKey.trim() && !form.keyReadFailure;
  const account = useSyncAccountInfo(accountConnected && (provider === "readaware" || withoutOwnKey));
  const credits = account?.limits?.aiMonthlyCredits;
  // The value moment for built-in AI: no key of the reader's own and a plan
  // without it. Offered here only, where the missing key is visible.
  const purchase = usePlanPurchase();
  const offer =
    account && credits === 0 && (provider === "readaware" || withoutOwnKey)
      ? planOffer({ kind: "built-in-ai" }, account, purchaseChannel())
      : null;

  const gap: AISetupGap | null =
    provider === "readaware" && !accountConnected
      ? "account"
      : provider === "readaware" && account !== null && credits === 0
        ? "plan"
        : provider === "custom" && !customBaseUrl.trim()
          ? "address"
          : provider !== "readaware" && !apiKey.trim()
            ? "key"
            : !model.trim()
              ? "model"
              : form.invalidCustomMaxOutputTokens || form.invalidSeparateFastModel
                ? "value"
                : null;
  const test = useAIConnectionTest(form.config, gap === null, form.flush);

  // Every edit invalidates a test result: it certified the form as it was.
  const change = (patch: Partial<AIConfigDraft> | ((draft: AIConfigDraft) => Partial<AIConfigDraft>)) => {
    form.edit(patch);
    test.resetTest();
  };
  const changeProvider = (next: AIConfigDraft["provider"]) => {
    form.changeProvider(next);
    test.resetTest();
  };
  const clear = () => {
    form.clear();
    test.resetTest();
  };

  return {
    draft: form.draft,
    isConfigured: form.isConfigured,
    invalidCustomMaxOutputTokens: form.invalidCustomMaxOutputTokens,
    keyReadFailure: form.keyReadFailure,
    retryKeyRead: form.retryKeyRead,
    flush: form.flush,
    gap,
    change,
    changeProvider,
    clear,
    test,
    accountConnected,
    account,
    offer,
    purchase,
  };
}

export type AISetup = ReturnType<typeof useAISetup>;
