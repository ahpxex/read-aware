import { Button, Caption, InlineError, SettingsRow, Stack, TextField, Toggle } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { useLocalApi } from "../hooks/useLocalApi";
import { SettingsGroup } from "./SettingsGroup";

export function LocalApiPanel() {
  const { t } = useTranslation("settings");
  const state = useLocalApi();
  if (!state.supported) return null;
  return (
    <SettingsGroup title={t("localApi.title")}>
      <Stack gap="lg">
        <SettingsRow
          title={t("localApi.enabled")}
          description={t("localApi.description")}
          control={
            <Toggle
              aria-label={t("localApi.enabled")}
              checked={state.status?.enabled ?? false}
              disabled={state.busy || !state.status}
              onChange={(enabled) => void state.change(enabled)}
            />
          }
        />
        {state.failure && (
          <InlineError
            // Reading the status again is offered only while it is unknown,
            // and only when asking again can honestly help.
            onRetry={!state.status && state.failure.retryable ? () => void state.refresh() : undefined}
            retryLabel={t("localApi.refresh")}
          >
            {state.failure.body}
          </InlineError>
        )}
        {state.status?.enabled && (
          <>
            <TextField label={t("localApi.address")} value={state.status.baseUrl} readOnly />
            <Caption role="status">{state.status.running ? t("localApi.running") : t("localApi.stopped")}</Caption>
            {!state.status.running && (
              <div>
                <Button variant="outline" size="sm" disabled={state.busy} onClick={() => void state.retry()}>
                  {t("localApi.start")}
                </Button>
              </div>
            )}
            <div className="flex flex-wrap gap-2 pointer-coarse:gap-y-3">
              <Button variant="outline" size="sm" disabled={state.busy} onClick={() => void state.copyConnection()}>
                {t("localApi.copyConnection")}
              </Button>
              <Button variant="ghost" size="sm" disabled={state.busy} onClick={() => void state.rotate()}>
                {t("localApi.rotate")}
              </Button>
            </div>
            <Caption>{t("localApi.skillHint")}</Caption>
            <div className="flex flex-wrap gap-2 pointer-coarse:gap-y-3">
              <Button variant="outline" size="sm" disabled={state.busy} onClick={() => void state.copyInstallPrompt()}>
                {t("localApi.copyInstallPrompt")}
              </Button>
              <Button variant="ghost" size="sm" disabled={state.busy} onClick={() => void state.openSkill()}>
                {t("localApi.viewSkill")}
              </Button>
            </div>
          </>
        )}
      </Stack>
    </SettingsGroup>
  );
}
