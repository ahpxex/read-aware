import { Eye, EyeSlash } from "@phosphor-icons/react";
import { WEB_PROVIDERS } from "@read-aware/agent";
import { IconButton, InlineError, Plate, Select, SettingsGroup, SettingsRow, TextFieldRow } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import type { useSearchConfig } from "../hooks/useSearchConfig";
import { ConnectionTest } from "./ConnectionTest";
import { KeyLink } from "./KeyLink";

/** The page of web search under Settings → AI: who searches, and with which key. */
export function SearchConfigPanel({ state }: { state: ReturnType<typeof useSearchConfig> }) {
  const { t } = useTranslation("settings");
  const provider = WEB_PROVIDERS[state.config.provider];
  return (
    <SettingsGroup>
      <SettingsRow
        title={t("search.provider")}
        description={
          state.config.provider === "brave"
            ? t("search.braveFetchHint")
            : provider.supportsFetch
              ? undefined
              : t("search.noFetchHint")
        }
        control={
          <Select
            variant="row"
            ariaLabel={t("search.provider")}
            value={state.config.provider}
            onChange={state.changeProvider}
            options={Object.entries(WEB_PROVIDERS).map(([value, { label }]) => ({ value, label }))}
          />
        }
      />
      <TextFieldRow
        label={t("search.apiKey")}
        hint={t("search.keyHint")}
        description={<KeyLink href={provider.keyUrl}>{t("search.getKey")}</KeyLink>}
        type={state.showKey ? "text" : "password"}
        autoComplete="off"
        value={state.config.apiKey}
        onChange={(event) => state.change({ apiKey: event.target.value })}
        onBlur={state.flush}
        placeholder={t("ai.model.pasteKey")}
        trailingAction={
          <IconButton
            size="sm"
            label={state.showKey ? t("aiConfig.hide") : t("aiConfig.show")}
            onClick={() => state.setShowKey(!state.showKey)}
            icon={state.showKey ? <EyeSlash size={15} /> : <Eye size={15} />}
          />
        }
      />
      {state.readError && (
        <Plate.Block>
          <InlineError compact>{state.readError}</InlineError>
        </Plate.Block>
      )}
      <ConnectionTest
        label={state.testing ? t("search.testing") : t("search.test")}
        disabled={state.testing || !state.config.apiKey.trim()}
        onTest={() => void state.test()}
        result={state.result}
      />
    </SettingsGroup>
  );
}
