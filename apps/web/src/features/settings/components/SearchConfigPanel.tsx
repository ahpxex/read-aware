import { Eye, EyeSlash } from "@phosphor-icons/react";
import { WEB_PROVIDERS } from "@read-aware/agent";
import { Button, Caption, IconButton, InlineError, Select, Stack, TextField, Toggle } from "@read-aware/ui";
import { KeyLink } from "./KeyLink";
import { SettingsGroup } from "./SettingsGroup";
import { useTranslation } from "@/i18n";
import { useSearchConfig } from "../hooks/useSearchConfig";

export function SearchConfigPanel() {
  const { t } = useTranslation("settings");
  const state = useSearchConfig();
  return (
    <SettingsGroup
      title={t("search.title")}
      description={t("search.description")}
      aside={
        <Toggle
          className="ml-auto"
          aria-label={t("search.enabled")}
          checked={state.config.enabled}
          onChange={(enabled) => state.change({ enabled })}
        />
      }
    >
      <Stack gap="lg">
        {state.readError && <InlineError>{state.readError}</InlineError>}
        <Select
          label={t("search.provider")}
          value={state.config.provider}
          onChange={state.changeProvider}
          options={Object.entries(WEB_PROVIDERS).map(([value, provider]) => ({ value, label: provider.label }))}
        />
        <TextField
          label={t("search.apiKey")}
          type={state.showKey ? "text" : "password"}
          autoComplete="off"
          value={state.config.apiKey}
          onChange={(event) => state.change({ apiKey: event.target.value })}
          onBlur={state.flush}
          placeholder={t("search.keyPlaceholder")}
          helperText={
            <>
              {t("search.keyHint")}{" "}
              <KeyLink href={WEB_PROVIDERS[state.config.provider].keyUrl}>{t("search.getKey")}</KeyLink>
            </>
          }
          trailingAction={
            <IconButton
              size="sm"
              label={state.showKey ? t("aiConfig.hide") : t("aiConfig.show")}
              onClick={() => state.setShowKey(!state.showKey)}
              icon={state.showKey ? <EyeSlash /> : <Eye />}
            />
          }
        />
        {state.config.provider === "brave" && <Caption>{t("search.braveFetchHint")}</Caption>}
        {!WEB_PROVIDERS[state.config.provider].supportsFetch && <Caption>{t("search.noFetchHint")}</Caption>}
        <div>
          <Button
            variant="outline"
            size="sm"
            disabled={state.testing || !state.config.apiKey.trim()}
            onClick={() => void state.test()}
          >
            {state.testing ? t("search.testing") : t("search.test")}
          </Button>
        </div>
        {state.result?.success && <Caption role="status">{state.result.message}</Caption>}
        {state.result && !state.result.success && <InlineError>{state.result.message}</InlineError>}
      </Stack>
    </SettingsGroup>
  );
}
