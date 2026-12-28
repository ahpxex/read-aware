import { Body, Button, Dialog, Progress, Stack, TextField } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import type { useBackupImport } from "../hooks/useBackupImport";
import { backupMergedText } from "../lib/backup-counts-text";
import { BackupImportSummary } from "./BackupImportSummary";

export type BackupImportFlow = ReturnType<typeof useBackupImport>;
export function BackupImportDialog({ flow }: { flow: BackupImportFlow }) {
  const { t } = useTranslation("settings");
  const view = flow.view;
  return (
    <Dialog
      open={view !== null && view.step !== "consent"}
      onClose={flow.cancel}
      title={t("dataSync.importDialog.title")}
      className="w-full max-w-lg max-h-full overflow-y-auto"
    >
      {view?.step === "form" ? (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void flow.submit();
          }}
        >
          <Stack gap="md">
            <Body size="sm" className="text-fg-muted">
              {t("dataSync.importDialog.description")}
            </Body>
            <TextField
              type="password"
              autoComplete="current-password"
              label={t("dataSync.exportDialog.password")}
              value={view.password}
              onChange={(event) => flow.edit({ password: event.target.value })}
            />
            {view.error && (
              <Body size="sm" role="alert">
                {view.error === "password" ? t("dataSync.exportDialog.passwordError") : view.error}
              </Body>
            )}
            <Stack direction="horizontal" justify="end" gap="sm" wrap>
              <Button type="button" variant="ghost" onClick={flow.cancel}>
                {t("dataSync.deleteAll.cancel")}
              </Button>
              <Button type="submit">{t("dataSync.importDialog.open")}</Button>
            </Stack>
          </Stack>
        </form>
      ) : view?.step === "running" ? (
        <Stack gap="md">
          <div role="status" aria-live="polite">
            <Progress
              value={null}
              label={
                view.cancelling
                  ? t("dataSync.exportDialog.cancelling")
                  : t(`dataSync.importDialog.phases.${view.progress ?? "choosing"}`)
              }
            />
          </div>
          <Button variant="ghost" disabled={view.cancelling} onClick={flow.cancel}>
            {t("dataSync.deleteAll.cancel")}
          </Button>
        </Stack>
      ) : view?.step === "review" ? (
        <BackupImportSummary flow={flow} view={view} />
      ) : view?.step === "result" ? (
        <Stack gap="md">
          <Body size="sm" className="text-fg-muted">
            {backupMergedText(t, {
              entries: view.receipt.domainRows,
              files: view.receipt.files,
              namespaces: view.receipt.plugins,
              credentials: view.receipt.credentials,
            })}
          </Body>
          {view.receipt.cleanupPending && (
            <Body size="sm" className="text-fg-muted">
              {t("dataSync.importDialog.cleanupPending")}
            </Body>
          )}
          <Body size="sm" className="text-fg-muted">
            {t("dataSync.importDialog.reloadNotice")}
          </Body>
          <Button onClick={flow.reload}>{t("dataSync.importDialog.reload")}</Button>
        </Stack>
      ) : view?.step === "failure" ? (
        <Stack gap="md">
          <Body size="sm" role="alert">
            {view.error}
          </Body>
          <Button onClick={view.restart ? flow.reload : flow.cancel}>
            {t(view.restart ? "dataSync.importDialog.reload" : "dataSync.importDialog.close")}
          </Button>
        </Stack>
      ) : null}
    </Dialog>
  );
}
