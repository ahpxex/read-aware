/**
 * The model that reads along, as Settings → AI sets it: BYOK (bring your own
 * key) or the account's built-in AI, one row per value. The connection comes
 * first on the page (`AIConnectionGroup`); what few readers touch stands at its
 * foot (`AIAdvancedGroup`).
 */

import { useState, type Ref } from "react";
import type { CustomOpenAIApi } from "@read-aware/agent";
import {
  Button,
  IconButton,
  InlineError,
  Plate,
  Select,
  SettingsGroup,
  SettingsRow,
  TextFieldRow,
  Toggle,
} from "@read-aware/ui";
import { Eye, EyeSlash } from "@phosphor-icons/react";
import { describeError, useTranslation } from "@/i18n";
import {
  SUBSCRIPTION_MODELS,
  PROVIDER_LABELS,
  PROVIDER_KEY_URLS,
  THINKING_LEVELS,
  type AIProvider,
  type ThinkingLevel,
} from "@/features/ai/lib/ai-config";
import type { AISetup } from "../hooks/useAISetup";
import { useBuiltInAIUsage } from "../hooks/useBuiltInAIUsage";
import { useModelCatalog } from "../hooks/useModelCatalog";
import { BuiltInAIOffer } from "./BuiltInAIOffer";
import { ConnectionTest } from "./ConnectionTest";
import { KeyLink } from "./KeyLink";
import { ModelField } from "./ModelField";

type AIConnectionGroupProps = {
  setup: AISetup;
  /** The button that tests the connection: where the rest of the app sends a reader to run the test. */
  testRef?: Ref<HTMLButtonElement>;
};

export function AIConnectionGroup({ setup, testRef }: AIConnectionGroupProps) {
  const { t } = useTranslation(["settings", "common"]);
  const { provider, apiKey, model, useSeparateFastModel, customBaseUrl, customApi } = setup.draft;
  const { change, flush } = setup;
  const { isTesting, testResult, handleTest } = setup.test;
  const [showKey, setShowKey] = useState(false);
  const usage = useBuiltInAIUsage(setup.account);
  const keyFailure = setup.keyReadFailure ? describeError(setup.keyReadFailure) : null;
  const keyUrl = PROVIDER_KEY_URLS[provider];
  const catalog = useModelCatalog(provider);

  const handleModelChange = (value: string) =>
    change((draft) => (draft.useSeparateFastModel ? { model: value } : { model: value, fastModel: value }));

  return (
    <>
      <SettingsGroup title={t("ai.connection")}>
        <SettingsRow
          title={t("aiConfig.provider")}
          description={
            provider !== "readaware"
              ? undefined
              : !setup.accountConnected
                ? t("aiConfig.readaware.notConnected")
                : setup.gap === "plan"
                  ? t("aiConfig.readaware.requiresPaid")
                  : t("aiConfig.readaware.description")
          }
          control={
            <Select
              variant="row"
              ariaLabel={t("aiConfig.provider")}
              value={provider}
              onChange={(value) => setup.changeProvider(value as AIProvider)}
              options={Object.entries(PROVIDER_LABELS).map(([value, label]) => ({ value, label }))}
            />
          }
          detail={
            provider === "readaware" && !setup.offer && usage ? (
              <p className="text-caption text-fg-muted tabular-nums">{usage}</p>
            ) : undefined
          }
        />

        {provider === "custom" && (
          <>
            <TextFieldRow
              label={t("aiConfig.customBaseUrl.label")}
              hint={t("aiConfig.customBaseUrl.helper")}
              type="url"
              value={customBaseUrl}
              onChange={(event) => change({ customBaseUrl: event.target.value })}
              onBlur={flush}
              placeholder="https://api.example.com/v1"
            />
            <SettingsRow
              title={t("aiConfig.customApi.label")}
              control={
                <Select
                  variant="row"
                  ariaLabel={t("aiConfig.customApi.label")}
                  value={customApi}
                  onChange={(value) => change({ customApi: value as CustomOpenAIApi })}
                  options={[
                    { value: "openai-completions", label: t("aiConfig.customApi.chatCompletions") },
                    { value: "openai-responses", label: t("aiConfig.customApi.responses") },
                  ]}
                />
              }
            />
          </>
        )}

        {provider !== "readaware" && (
          <TextFieldRow
            label={t("aiConfig.apiKey.label")}
            hint={t("aiConfig.apiKey.helper")}
            description={keyUrl && <KeyLink href={keyUrl}>{t("aiConfig.getKey")}</KeyLink>}
            type={showKey ? "text" : "password"}
            value={apiKey}
            onChange={(event) => change({ apiKey: event.target.value })}
            onBlur={flush}
            placeholder={t("ai.model.pasteKey")}
            trailingAction={
              <IconButton
                size="sm"
                label={showKey ? t("aiConfig.hide") : t("aiConfig.show")}
                icon={showKey ? <EyeSlash size={15} /> : <Eye size={15} />}
                onClick={() => setShowKey(!showKey)}
              />
            }
          />
        )}
        {keyFailure && (
          <Plate.Block>
            <InlineError
              compact
              onRetry={keyFailure.retryable ? () => void setup.retryKeyRead() : undefined}
              retryLabel={t("common:errorBoundary.retry")}
            >
              {t("aiConfig.apiKey.readFailed", { reason: keyFailure.body })}
            </InlineError>
          </Plate.Block>
        )}

        {/* The simple setup has one model. Fast follows it unless the advanced
            override is enabled below. */}
        <ModelField
          provider={provider}
          catalog={catalog}
          label={t("aiConfig.model")}
          hint={t(useSeparateFastModel ? "aiConfig.smartModelHelper" : "aiConfig.modelHelper")}
          value={model}
          onChange={handleModelChange}
          onBlur={flush}
          placeholder={t("ai.model.choose")}
        />
        <ConnectionTest
          label={isTesting ? t("aiConfig.testing") : t("aiConfig.test")}
          disabled={setup.gap !== null || isTesting}
          onTest={() => void handleTest()}
          result={testResult}
          buttonRef={testRef}
        >
          {setup.isConfigured && (
            <Button size="xs" variant="ghost" onClick={setup.clear}>
              {t("aiConfig.clear")}
            </Button>
          )}
        </ConnectionTest>
      </SettingsGroup>

      {/* No key yet, or a plan without it: the plan that brings built-in AI. */}
      <BuiltInAIOffer setup={setup} />
    </>
  );
}

export function AIAdvancedGroup({ setup }: { setup: AISetup }) {
  const { t } = useTranslation("settings");
  const {
    provider,
    fastModel,
    useSeparateFastModel,
    thinkingLevel,
    fastThinkingLevel,
    customSupportsThinking,
    customMaxOutputTokens,
    openRouterSort,
    openRouterOrder,
    openRouterAllowFallbacks,
  } = setup.draft;
  const { change, flush } = setup;
  const catalog = useModelCatalog(provider);
  const modelIds =
    provider === "readaware"
      ? SUBSCRIPTION_MODELS.map((option) => option.value)
      : catalog.models.map((entry) => entry.id);
  const thinkingOptions = THINKING_LEVELS.map((level) => ({
    value: level,
    label: t(`aiConfig.thinkingLevels.${level}`),
  }));

  const handleSeparateFastModelChange = (enabled: boolean) =>
    change((draft) => {
      if (!enabled)
        return { useSeparateFastModel: false, fastModel: draft.model, fastThinkingLevel: draft.thinkingLevel };
      const distinctFastModel = [draft.fastModel, ...modelIds].find(
        (candidate) => candidate && candidate !== draft.model,
      );
      return { useSeparateFastModel: true, fastModel: distinctFastModel || "" };
    });

  const thinkingRow = (label: string, hint: string, value: ThinkingLevel, onChange: (level: ThinkingLevel) => void) => (
    <SettingsRow
      title={label}
      hint={hint}
      control={
        <Select
          variant="row"
          ariaLabel={label}
          value={value}
          onChange={(level) => onChange(level as ThinkingLevel)}
          options={thinkingOptions}
        />
      }
    />
  );
  // pi maps these levels onto each provider's thinking parameters.
  // Unsupported models ignore them. A shared model has one effort; separate
  // model tiers may diverge. The subscription proxy leaves reasoning to the
  // upstream, so it offers no effort dial.
  const offersThinking = provider !== "readaware" && (provider !== "custom" || customSupportsThinking);

  return (
    <SettingsGroup title={t("aiConfig.advancedSettings")}>
      {provider === "custom" && (
        <>
          <SettingsRow
            title={t("aiConfig.customSupportsThinking")}
            control={
              <Toggle
                aria-label={t("aiConfig.customSupportsThinking")}
                checked={customSupportsThinking}
                onChange={(checked) => change({ customSupportsThinking: checked })}
              />
            }
          />
          <TextFieldRow
            label={t("aiConfig.customMaxOutputTokens.label")}
            hint={t("aiConfig.customMaxOutputTokens.helper")}
            type="number"
            min={1}
            step={1}
            value={customMaxOutputTokens}
            onChange={(event) => change({ customMaxOutputTokens: event.target.value })}
            onBlur={flush}
            placeholder={t("aiConfig.customMaxOutputTokens.placeholder")}
            error={setup.invalidCustomMaxOutputTokens ? t("aiConfig.customMaxOutputTokens.error") : undefined}
          />
        </>
      )}

      {/* What Fast is for is said before the choice, not once it is made. */}
      <SettingsRow
        title={t("aiConfig.separateFastModel")}
        description={t("aiConfig.fastModelHelper")}
        control={
          <Toggle
            aria-label={t("aiConfig.separateFastModel")}
            checked={useSeparateFastModel}
            onChange={handleSeparateFastModelChange}
          />
        }
      />
      {useSeparateFastModel && (
        <ModelField
          provider={provider}
          catalog={catalog}
          label={t("aiConfig.fastModel")}
          value={fastModel}
          onChange={(value) => change({ fastModel: value })}
          onBlur={flush}
          placeholder={t("ai.model.choose")}
        />
      )}

      {offersThinking &&
        (useSeparateFastModel ? (
          <>
            {thinkingRow(
              t("aiConfig.smartThinking"),
              t("aiConfig.smartThinkingHelper"),
              thinkingLevel,
              (thinkingLevel) => change({ thinkingLevel }),
            )}
            {thinkingRow(
              t("aiConfig.fastThinking"),
              t("aiConfig.fastThinkingHelper"),
              fastThinkingLevel,
              (fastThinkingLevel) => change({ fastThinkingLevel }),
            )}
          </>
        ) : (
          thinkingRow(t("aiConfig.thinking"), t("aiConfig.thinkingHelper"), thinkingLevel, (level) =>
            change({ thinkingLevel: level, fastThinkingLevel: level }),
          )
        ))}

      {provider === "openrouter" && (
        <>
          <SettingsRow
            title={t("aiConfig.openRouter.sort.label")}
            hint={t("aiConfig.openRouter.sort.helper")}
            control={
              <Select
                variant="row"
                ariaLabel={t("aiConfig.openRouter.sort.label")}
                value={openRouterSort}
                onChange={(value) => change({ openRouterSort: value })}
                options={[
                  { value: "", label: t("aiConfig.openRouter.sort.default") },
                  { value: "price", label: t("aiConfig.openRouter.sort.price") },
                  { value: "throughput", label: t("aiConfig.openRouter.sort.throughput") },
                  { value: "latency", label: t("aiConfig.openRouter.sort.latency") },
                ]}
              />
            }
          />
          <TextFieldRow
            label={t("aiConfig.openRouter.order.label")}
            hint={t("aiConfig.openRouter.order.helper")}
            value={openRouterOrder}
            onChange={(event) => change({ openRouterOrder: event.target.value })}
            onBlur={flush}
            placeholder="coreweave, deepinfra"
          />
          <SettingsRow
            title={t("aiConfig.openRouter.allowFallbacks")}
            control={
              <Toggle
                aria-label={t("aiConfig.openRouter.allowFallbacks")}
                checked={openRouterAllowFallbacks}
                onChange={(checked) => change({ openRouterAllowFallbacks: checked })}
              />
            }
          />
        </>
      )}
    </SettingsGroup>
  );
}
