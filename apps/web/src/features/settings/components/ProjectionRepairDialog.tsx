import { Alert, Body, Button, Dialog, Spinner } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { describeError } from "@/i18n/describe-error";
import type { useProjectionRepair } from "../hooks/useProjectionRepair";

/** What the check of the library against its history found, and the repair, which only a press here starts. */
export function ProjectionRepairDialog({
  repair: { state, close, confirm },
}: {
  repair: ReturnType<typeof useProjectionRepair>;
}) {
  const { t } = useTranslation(["settings", "common"]);
  return (
    <Dialog open={state !== null} onClose={close} title={t("settings:about.diagnostics.repair.title")}>
      <div className="space-y-4">
        {state?.step === "checking" || state?.step === "working" ? (
          <div role="status" className="flex items-center gap-2">
            <Spinner size="sm" />
            <Body size="sm" className="text-fg-muted">
              {t(
                state.step === "checking"
                  ? "settings:about.diagnostics.repair.checking"
                  : "settings:about.diagnostics.repair.working",
              )}
            </Body>
          </div>
        ) : state?.step === "preview" ? (
          <>
            <Body size="sm" className="text-fg-muted">
              {t(
                state.report.consistent
                  ? "settings:about.diagnostics.repair.consistent"
                  : "settings:about.diagnostics.repair.preview",
              )}
            </Body>
            {!state.report.consistent && (
              <Body size="sm" className="text-fg-muted">
                {t("settings:about.diagnostics.repair.warning")}
              </Body>
            )}
          </>
        ) : state?.step === "done" ? (
          <Body size="sm" className="text-fg-muted">
            {t("settings:about.diagnostics.repair.done")}
          </Body>
        ) : state?.step === "failed" ? (
          <Alert variant="destructive">{describeError(state.error).body}</Alert>
        ) : null}
        <div className="flex flex-wrap justify-end gap-2">
          {state?.step === "done" ? (
            <Button onClick={() => window.location.reload()}>{t("settings:about.diagnostics.repair.reload")}</Button>
          ) : (
            state?.step !== "working" && (
              <Button variant="ghost" onClick={close}>
                {t("settings:about.diagnostics.done")}
              </Button>
            )
          )}
          {state?.step === "preview" && !state.report.consistent && (
            <Button variant="danger" onClick={() => void confirm()}>
              {t("settings:about.diagnostics.repair.confirm")}
            </Button>
          )}
        </div>
      </div>
    </Dialog>
  );
}
