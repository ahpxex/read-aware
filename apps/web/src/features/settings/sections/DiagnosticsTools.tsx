/**
 * Settings → About → More diagnostics: a report kept as a file, the log
 * folder, and the check of the library against its history. The dialogs
 * belong to the section (`AboutPanel`), which answers requests for them from
 * either of its pages.
 */
import { Button, Plate, SettingsRow, Spinner } from "@read-aware/ui";

import { revealItemInDir } from "@/platform/native-opener";
import { isMobileOS, isTauri } from "@/platform/environment";
import { createLogger } from "@/platform/logger";
import { useTranslation } from "@/i18n";
import type { useDiagnosticsReport } from "../hooks/useDiagnosticsReport";
import type { useProjectionRepair } from "../hooks/useProjectionRepair";
import { diagnosticsLogDir } from "../lib/diagnostics";

const log = createLogger("diagnostics");

export function DiagnosticsTools({
  diagnostics: { report, open },
  repair,
}: {
  diagnostics: ReturnType<typeof useDiagnosticsReport>;
  repair: ReturnType<typeof useProjectionRepair>;
}) {
  const { t } = useTranslation("settings");

  const handleRevealLogs = async () => {
    try {
      await revealItemInDir(await diagnosticsLogDir());
    } catch (error) {
      log.error("revealing the log folder failed", error);
    }
  };

  return (
    <Plate>
      <SettingsRow
        title={t("about.diagnostics.exportRow.title")}
        hint={t("about.diagnostics.exportRow.description")}
        control={
          <Button variant="outline" size="xs" disabled={report !== null} onClick={() => open("export")}>
            {report?.step === "assembling" && report.action === "export" && <Spinner size="sm" />}
            {t("about.diagnostics.exportRow.button")}
          </Button>
        }
      />
      {isTauri() && !isMobileOS() && (
        <SettingsRow
          title={t("about.diagnostics.logsRow.title")}
          hint={t("about.diagnostics.logsRow.description")}
          control={
            <Button variant="outline" size="xs" onClick={() => void handleRevealLogs()}>
              {t("about.diagnostics.logsRow.button")}
            </Button>
          }
        />
      )}
      {isTauri() && (
        <SettingsRow
          title={t("about.diagnostics.repair.title")}
          hint={t("about.diagnostics.repair.description")}
          control={
            <Button variant="outline" size="xs" disabled={repair.state !== null} onClick={repair.open}>
              {t("about.diagnostics.repair.check")}
            </Button>
          }
        />
      )}
    </Plate>
  );
}
