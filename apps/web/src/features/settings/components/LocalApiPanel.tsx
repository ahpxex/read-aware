import { Button, Plate, SettingsGroup, SettingsRow } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import type { useLocalApi } from "../hooks/useLocalApi";
import { LocalApiFailure } from "./LocalApiFailure";

/** The page of the local API under Settings → AI: where another app connects, with what, and how it learns to. */
export function LocalApiPanel({ state }: { state: ReturnType<typeof useLocalApi> }) {
  const { t } = useTranslation("settings");
  const { status, busy } = state;
  return (
    <>
      {state.failure && (
        <SettingsGroup>
          <Plate.Block>
            <LocalApiFailure state={state} />
          </Plate.Block>
        </SettingsGroup>
      )}
      {status?.enabled && (
        <>
          <SettingsGroup title={t("localApi.connection")}>
            <SettingsRow
              title={t("localApi.address")}
              description={<span role="status">{t(status.running ? "localApi.running" : "localApi.stopped")}</span>}
              control={
                status.running ? (
                  <code className="min-w-0 select-text font-mono text-caption text-fg [overflow-wrap:anywhere]">
                    {status.baseUrl}
                  </code>
                ) : (
                  <Button variant="outline" size="xs" disabled={busy} onClick={() => void state.retry()}>
                    {t("localApi.start")}
                  </Button>
                )
              }
            />
            <SettingsRow
              title={t("localApi.token")}
              description={t("localApi.tokenDescription")}
              control={
                <div className="flex flex-wrap justify-end gap-2 pointer-coarse:gap-y-3">
                  <Button variant="ghost" size="xs" disabled={busy} onClick={() => void state.rotate()}>
                    {t("localApi.rotate")}
                  </Button>
                  <Button variant="outline" size="xs" disabled={busy} onClick={() => void state.copyConnection()}>
                    {t("localApi.copyConnection")}
                  </Button>
                </div>
              }
            />
          </SettingsGroup>
          <SettingsGroup title={t("localApi.skill")}>
            <SettingsRow
              title={t("localApi.installPromptTitle")}
              description={t("localApi.skillHint")}
              control={
                <div className="flex flex-wrap justify-end gap-2 pointer-coarse:gap-y-3">
                  <Button variant="ghost" size="xs" disabled={busy} onClick={() => void state.openSkill()}>
                    {t("localApi.viewSkill")}
                  </Button>
                  <Button variant="outline" size="xs" disabled={busy} onClick={() => void state.copyInstallPrompt()}>
                    {t("localApi.copyInstallPrompt")}
                  </Button>
                </div>
              }
            />
          </SettingsGroup>
        </>
      )}
    </>
  );
}
