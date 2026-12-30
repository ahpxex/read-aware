import { Button, Dialog, Spinner } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import type { useDiagnosticsReport } from "../hooks/useDiagnosticsReport";

/** All of a report, shown before it is sent or saved, and the receipt of one that was sent. */
export function DiagnosticsReportDialog({
  diagnostics: { report, confirm, close },
}: {
  diagnostics: ReturnType<typeof useDiagnosticsReport>;
}) {
  const { t } = useTranslation("settings");
  return (
    <Dialog
      open={report !== null}
      onClose={close}
      title={t(report?.action === "export" ? "about.diagnostics.exportRow.title" : "about.diagnostics.dialogTitle")}
    >
      {report?.step === "sent" ? (
        <div className="space-y-4">
          <p className="text-sm leading-6 text-fg-muted">{t("about.diagnostics.sentBody")}</p>
          <p className="select-all break-all rounded-control border border-border bg-fill px-3 py-2 font-mono text-caption text-fg">
            {report.reportId}
          </p>
          <div className="flex justify-end">
            <Button size="sm" onClick={close}>
              {t("about.diagnostics.done")}
            </Button>
          </div>
        </div>
      ) : report?.step === "assembling" ? (
        <div className="flex justify-center py-6">
          <Spinner />
        </div>
      ) : report ? (
        <div className="space-y-4">
          <p className="text-sm leading-6 text-fg-muted">{t("about.diagnostics.previewBody")}</p>
          <pre className="max-h-64 overflow-auto rounded-control border border-border bg-fill px-3 py-2 font-mono text-caption leading-5 text-fg-muted">
            {JSON.stringify(report.bundle, null, 2)}
          </pre>
          <div className="flex flex-wrap justify-end gap-2">
            <Button variant="ghost" size="sm" disabled={report.step === "working"} onClick={close}>
              {t("about.diagnostics.cancel")}
            </Button>
            <Button size="sm" disabled={report.step === "working"} onClick={() => void confirm()}>
              {report.step === "working" && <Spinner size="sm" />}
              {t(report.action === "export" ? "about.diagnostics.exportRow.button" : "about.diagnostics.send")}
            </Button>
          </div>
        </div>
      ) : null}
    </Dialog>
  );
}
