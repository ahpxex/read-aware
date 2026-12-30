import { Eye, EyeSlash } from "@phosphor-icons/react";
import { WEB_PROVIDERS } from "@read-aware/agent";
import {
  Button,
  IconButton,
  InlineError,
  Plate,
  Select,
  SettingsGroup,
  SettingsRow,
  TextFieldRow,
} from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import type { useSearchConfig } from "../hooks/useSearchConfig";
import { KeyLink } from "./KeyLink";

/** The page of web search under Settings → AI: who searches, and with which key. */
export function SearchConfigPanel({ state }: { state: ReturnType<typeof useSearchConfig> }) {
  const { t } = useTranslation("settings");
  const provider = WEB_PROVIDERS[state.config.provider];
  return (
    <>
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
      </SettingsGroup>
      <div>
        <Button
          variant="outline"
          size="xs"
          disabled={state.testing || !state.config.apiKey.trim()}
          onClick={() => void state.test()}
        >
          {state.testing ? t("search.testing") : t("search.test")}
        </Button>
        {state.result && (
          <p
            role={state.result.success ? "status" : "alert"}
            className={cn("mt-2 text-caption leading-relaxed", state.result.success ? "text-fg-muted" : "text-danger")}
          >
            {state.result.message}
          </p>
        )}
      </div>
    </>
  );
}
