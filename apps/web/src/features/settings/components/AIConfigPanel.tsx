/**
 * AI Configuration Panel for Settings
 * BYOK (Bring Your Own Key) setup
 */

import { useState, type ReactNode } from "react";
import type { CustomOpenAIApi } from "@read-aware/agent";
import {
  Accordion,
  Button,
  Caption,
  Divider,
  IconButton,
  InlineError,
  Select,
  Stack,
  TextField,
  Toggle,
} from "@read-aware/ui";
import { Eye, EyeSlash } from "@phosphor-icons/react";
import { cn } from "@read-aware/ui/cn";
import { describeError, Trans, useTranslation } from "@/i18n";
import { useExternalLink } from "@/hooks/useExternalLink";
import { useExternalPurchaseAllowed } from "../hooks/useExternalPurchaseAllowed";
import { usePlanPurchase } from "../hooks/usePlanPurchase";
import { useSyncAccountInfo } from "../hooks/useSyncAccountInfo";
import { useSyncConnection } from "../hooks/useSyncConnection";
import { planOffer } from "../lib/plan-value";
import { PlanOffer } from "./PlanOffer";
import { useAIConnectionTest } from "../hooks/useAIConnectionTest";
import { useAIConfigDraft } from "../hooks/useAIConfigDraft";
import { useMaintenanceSurface } from "../hooks/useMaintenanceSurface";
import {
  SUBSCRIPTION_MODELS,
  PROVIDER_LABELS,
  PROVIDER_KEY_URLS,
  THINKING_LEVELS,
  type AIProvider,
  type ThinkingLevel,
} from "@/features/ai/lib/ai-config";
import type { AIConfigDraft } from "../lib/ai-config-draft";
import { ModelField } from "./ModelField";
import { useModelCatalog } from "../hooks/useModelCatalog";

type AIConfigPanelProps = {
  advancedContent?: ReactNode;
};

export function AIConfigPanel({ advancedContent }: AIConfigPanelProps) {
  const { t } = useTranslation(["settings", "common"]);
  const openExternalLink = useExternalLink();
  const connectionTestRef = useMaintenanceSurface("ai-connection");
  const form = useAIConfigDraft();
  const {
    provider,
    apiKey,
    model,
    fastModel,
    useSeparateFastModel,
    thinkingLevel,
    fastThinkingLevel,
    customBaseUrl,
    customApi,
    customSupportsThinking,
    customMaxOutputTokens,
    openRouterSort,
    openRouterOrder,
    openRouterAllowFallbacks,
  } = form.draft;
  const { flush: flushConfig, invalidCustomMaxOutputTokens, invalidSeparateFastModel } = form;
  const [showKey, setShowKey] = useState(false);

  // The ReadAware subscription rides the sync account: the panel reads its
  // tier + credits to render an honest status line, but the relay is the
  // enforcement point either way — offline the panel lets the attempt through
  // and the proxy answers. A plugin transport has no ReadAware account.
  const sync = useSyncConnection();
  const accountConnected = sync.connected && sync.connectedTransport === null;
  // A key the store could not read is not "no key of your own".
  const withoutOwnKey = provider !== "readaware" && !apiKey.trim() && !form.keyReadFailure;
  const keyFailure = form.keyReadFailure ? describeError(form.keyReadFailure) : null;
  const subscriptionInfo = useSyncAccountInfo(accountConnected && (provider === "readaware" || withoutOwnKey));
  const subscriptionCredits = subscriptionInfo?.limits?.aiMonthlyCredits;
  const subscriptionReady = accountConnected && (subscriptionInfo === null || subscriptionCredits !== 0);
  // The value moment for built-in AI: no key of the reader's own and a plan
  // without it. Offered here only, where the missing key is visible.
  const purchaseAllowed = useExternalPurchaseAllowed();
  const purchase = usePlanPurchase(purchaseAllowed);
  const aiOffer =
    subscriptionInfo && subscriptionCredits === 0 && (provider === "readaware" || withoutOwnKey)
      ? planOffer({ kind: "built-in-ai" }, subscriptionInfo, purchaseAllowed)
      : null;
  const aiOfferView = aiOffer && (
    <PlanOffer
      offer={aiOffer}
      lead={t("dataSync.offer.builtInAi", { plan: t(`dataSync.tier.${aiOffer.plan.tier}`) })}
      busy={purchase.working}
      // Both hand-offs report their own failures (toast + log).
      onCheckout={(plan) => void purchase.checkout(plan)}
      onOpenPortal={() => void purchase.openPortal()}
    />
  );

  const providerOptions = Object.entries(PROVIDER_LABELS).map(([value, label]) => ({
    value: value as AIProvider,
    label,
  }));

  const catalog = useModelCatalog(provider);
  const modelOptions =
    provider === "readaware"
      ? SUBSCRIPTION_MODELS
      : catalog.models.map((entry) => ({ label: entry.name, value: entry.id }));
  const thinkingOptions = THINKING_LEVELS.map((level) => ({
    value: level,
    label: t(`aiConfig.thinkingLevels.${level}`),
  }));
  const customApiOptions = [
    {
      value: "openai-completions",
      label: t("aiConfig.customApi.chatCompletions"),
    },
    {
      value: "openai-responses",
      label: t("aiConfig.customApi.responses"),
    },
  ];
  const keyUrl = PROVIDER_KEY_URLS[provider];
  const isIncomplete =
    (provider === "readaware" ? !subscriptionReady : !apiKey.trim()) ||
    !model.trim() ||
    (provider === "custom" && !customBaseUrl.trim()) ||
    invalidCustomMaxOutputTokens ||
    invalidSeparateFastModel;
  const { isTesting, testResult, handleTest, resetTest } = useAIConnectionTest(form.config, !isIncomplete, flushConfig);

  // Every edit invalidates a test result: it certified the form as it was.
  const change = (patch: Partial<AIConfigDraft> | ((draft: AIConfigDraft) => Partial<AIConfigDraft>)) => {
    form.edit(patch);
    resetTest();
  };

  const handleProviderChange = (value: string) => {
    form.changeProvider(value as AIProvider);
    resetTest();
  };

  const handleClear = () => {
    form.clear();
    resetTest();
  };

  const handleModelChange = (value: string) =>
    change((draft) => (draft.useSeparateFastModel ? { model: value } : { model: value, fastModel: value }));

  const handleSeparateFastModelChange = (enabled: boolean) =>
    change((draft) => {
      if (!enabled)
        return { useSeparateFastModel: false, fastModel: draft.model, fastThinkingLevel: draft.thinkingLevel };
      const distinctFastModel = [draft.fastModel, ...modelOptions.map((option) => option.value)].find(
        (candidate) => candidate && candidate !== draft.model,
      );
      return { useSeparateFastModel: true, fastModel: distinctFastModel || "" };
    });

  const handleSharedThinkingChange = (value: string) => {
    const level = value as ThinkingLevel;
    change({ thinkingLevel: level, fastThinkingLevel: level });
  };

  return (
    <Stack gap="xl">
      <Stack gap="lg">
        <Select
          label={t("aiConfig.provider")}
          value={provider}
          onChange={handleProviderChange}
          options={providerOptions}
        />

        {provider === "custom" && (
          <>
            <TextField
              label={t("aiConfig.customBaseUrl.label")}
              type="url"
              value={customBaseUrl}
              onChange={(event) => change({ customBaseUrl: event.target.value })}
              onBlur={flushConfig}
              placeholder="https://api.example.com/v1"
              helperText={t("aiConfig.customBaseUrl.helper")}
            />
            <Select
              label={t("aiConfig.customApi.label")}
              value={customApi}
              onChange={(value) => change({ customApi: value as CustomOpenAIApi })}
              options={customApiOptions}
              helperText={t("aiConfig.customApi.helper")}
            />
          </>
        )}

        {provider === "readaware" ? (
          <Stack gap="xs">
            <Caption as="p" className="leading-relaxed">
              {t("aiConfig.readaware.description")}
            </Caption>
            {!accountConnected ? (
              <p className="text-xs leading-relaxed text-fg-muted">{t("aiConfig.readaware.notConnected")}</p>
            ) : aiOfferView ? (
              aiOfferView
            ) : subscriptionInfo ? (
              <p className="text-xs leading-relaxed text-fg-muted">
                {t("dataSync.connected.plan", {
                  tier: t(`dataSync.tier.${subscriptionInfo.tier ?? "free"}`),
                })}
                {" · "}
                {subscriptionCredits === 0
                  ? t("aiConfig.readaware.requiresPaid")
                  : subscriptionCredits == null
                    ? t("aiConfig.readaware.creditsUnlimited", {
                        used: subscriptionInfo.aiCreditsUsed ?? 0,
                      })
                    : t("aiConfig.readaware.credits", {
                        used: subscriptionInfo.aiCreditsUsed ?? 0,
                        total: subscriptionCredits,
                      })}
              </p>
            ) : null}
          </Stack>
        ) : (
          <TextField
            label={t("aiConfig.apiKey.label")}
            type={showKey ? "text" : "password"}
            value={apiKey}
            onChange={(event) => change({ apiKey: event.target.value })}
            onBlur={flushConfig}
            placeholder={t("aiConfig.apiKey.placeholder", {
              provider: PROVIDER_LABELS[provider],
            })}
            helperText={t("aiConfig.apiKey.helper")}
            trailingAction={
              <IconButton
                size="sm"
                label={showKey ? t("aiConfig.hide") : t("aiConfig.show")}
                icon={showKey ? <EyeSlash size={16} /> : <Eye size={16} />}
                onClick={() => setShowKey(!showKey)}
              />
            }
          />
        )}
        {keyFailure && (
          <InlineError
            compact
            onRetry={keyFailure.retryable ? () => void form.retryKeyRead() : undefined}
            retryLabel={t("common:errorBoundary.retry")}
          >
            {t("aiConfig.apiKey.readFailed", { reason: keyFailure.body })}
          </InlineError>
        )}

        {keyUrl && (
          <Caption as="p">
            <Trans
              t={t}
              i18nKey="aiConfig.getKey.generic"
              values={{ provider: PROVIDER_LABELS[provider] }}
              components={{
                // Trans treats the HTML void tag "link" as empty, losing its clickable text.
                keyLink: (
                  <a
                    href={keyUrl}
                    onClick={openExternalLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="underline underline-offset-4 hover:text-fg"
                  />
                ),
              }}
            />
          </Caption>
        )}

        {/* No key yet: the plan that brings built-in AI instead. */}
        {provider !== "readaware" && aiOfferView}

        {/* The simple setup has one model. Fast follows it unless the advanced
            override is enabled below. */}
        <ModelField
          provider={provider}
          catalog={catalog}
          label={t("aiConfig.model")}
          value={model}
          onChange={handleModelChange}
          onBlur={flushConfig}
          placeholder={t("aiConfig.model")}
          helperText={t("aiConfig.modelHelper")}
        />
      </Stack>

      <Stack gap="sm">
        <div className="flex gap-3">
          <Button ref={connectionTestRef} onClick={() => void handleTest()} disabled={isIncomplete || isTesting}>
            {isTesting ? t("aiConfig.testing") : t("aiConfig.test")}
          </Button>
          {form.isConfigured && (
            <Button variant="ghost" onClick={handleClear}>
              {t("aiConfig.clear")}
            </Button>
          )}
        </div>
        {testResult && (
          <p
            role="status"
            className={cn("text-xs leading-relaxed", testResult.success ? "text-fg-muted" : "text-danger")}
          >
            {testResult.message}
          </p>
        )}
      </Stack>

      <Accordion
        className="border-y border-border"
        items={[
          {
            label: t("aiConfig.advancedSettings"),
            content: (
              <Stack gap="lg">
                {provider === "custom" && (
                  <>
                    <Toggle
                      label={t("aiConfig.customSupportsThinking")}
                      checked={customSupportsThinking}
                      onChange={(checked) => change({ customSupportsThinking: checked })}
                    />
                    <TextField
                      label={t("aiConfig.customMaxOutputTokens.label")}
                      type="number"
                      min={1}
                      step={1}
                      value={customMaxOutputTokens}
                      onChange={(event) => change({ customMaxOutputTokens: event.target.value })}
                      onBlur={flushConfig}
                      placeholder={t("aiConfig.customMaxOutputTokens.placeholder")}
                      helperText={t("aiConfig.customMaxOutputTokens.helper")}
                      error={invalidCustomMaxOutputTokens ? t("aiConfig.customMaxOutputTokens.error") : undefined}
                    />
                  </>
                )}

                <Toggle
                  label={t("aiConfig.separateFastModel")}
                  checked={useSeparateFastModel}
                  onChange={handleSeparateFastModelChange}
                />

                {useSeparateFastModel && (
                  <ModelField
                    provider={provider}
                    catalog={catalog}
                    label={t("aiConfig.fastModel")}
                    value={fastModel}
                    onChange={(value) => change({ fastModel: value })}
                    onBlur={flushConfig}
                    placeholder={t("aiConfig.model")}
                    helperText={t("aiConfig.fastModelHelper")}
                  />
                )}

                {/* pi maps these levels onto each provider's thinking
                    parameters. Unsupported models ignore them. A shared model
                    has one effort; separate model tiers may diverge. The
                    subscription proxy leaves reasoning to the upstream, so it
                    offers no effort dial. */}
                {provider !== "readaware" &&
                  (provider !== "custom" || customSupportsThinking) &&
                  (useSeparateFastModel ? (
                    <>
                      <Select
                        label={t("aiConfig.smartThinking")}
                        value={thinkingLevel}
                        onChange={(value) => change({ thinkingLevel: value as ThinkingLevel })}
                        options={thinkingOptions}
                        helperText={t("aiConfig.smartThinkingHelper")}
                      />
                      <Select
                        label={t("aiConfig.fastThinking")}
                        value={fastThinkingLevel}
                        onChange={(value) => change({ fastThinkingLevel: value as ThinkingLevel })}
                        options={thinkingOptions}
                        helperText={t("aiConfig.fastThinkingHelper")}
                      />
                    </>
                  ) : (
                    <Select
                      label={t("aiConfig.thinking")}
                      value={thinkingLevel}
                      onChange={handleSharedThinkingChange}
                      options={thinkingOptions}
                      helperText={t("aiConfig.thinkingHelper")}
                    />
                  ))}

                {provider === "openrouter" && (
                  <>
                    <Divider />
                    <Stack gap="md">
                      <Select
                        label={t("aiConfig.openRouter.sort.label")}
                        value={openRouterSort}
                        onChange={(value) => change({ openRouterSort: value })}
                        options={[
                          { value: "", label: t("aiConfig.openRouter.sort.default") },
                          { value: "price", label: t("aiConfig.openRouter.sort.price") },
                          { value: "throughput", label: t("aiConfig.openRouter.sort.throughput") },
                          { value: "latency", label: t("aiConfig.openRouter.sort.latency") },
                        ]}
                        helperText={t("aiConfig.openRouter.sort.helper")}
                      />
                      <TextField
                        label={t("aiConfig.openRouter.order.label")}
                        value={openRouterOrder}
                        onChange={(event) => change({ openRouterOrder: event.target.value })}
                        onBlur={flushConfig}
                        placeholder="coreweave, deepinfra"
                        helperText={t("aiConfig.openRouter.order.helper")}
                      />
                      <Toggle
                        label={t("aiConfig.openRouter.allowFallbacks")}
                        checked={openRouterAllowFallbacks}
                        onChange={(checked) => change({ openRouterAllowFallbacks: checked })}
                      />
                    </Stack>
                  </>
                )}

                <Caption as="p" className="leading-relaxed">
                  {t("aiConfig.byok.body")}
                </Caption>

                {advancedContent && (
                  <>
                    <Divider />
                    {advancedContent}
                  </>
                )}
              </Stack>
            ),
          },
        ]}
      />
    </Stack>
  );
}
