/** The report form for one plugin, from the marketplace or its own page. */
import { useState } from "react";
import { Button, Caption, Dialog, InlineError, Select, TextArea, TextField } from "@read-aware/ui";
import { PLUGIN_REPORT_DETAILS_MAX, PLUGIN_REPORT_REASONS, type PluginReportReason } from "@read-aware/core";
import { useTranslation } from "@/i18n";
import type { PluginReportDraft } from "../hooks/usePluginReport";

type PluginReportDialogProps = {
  open: boolean;
  pluginName: string;
  sending: boolean;
  failed: boolean;
  onClose: () => void;
  onSend: (draft: PluginReportDraft) => void;
};

export function PluginReportDialog({ open, pluginName, sending, failed, onClose, onSend }: PluginReportDialogProps) {
  const { t } = useTranslation("plugins");
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t("report.actionFor", { name: pluginName })}
      className="w-full max-w-md"
      bounded
    >
      {/* Inside the dialog, so a report reopened starts empty. */}
      <ReportForm sending={sending} failed={failed} onClose={onClose} onSend={onSend} />
    </Dialog>
  );
}

function ReportForm({ sending, failed, onClose, onSend }: Omit<PluginReportDialogProps, "open" | "pluginName">) {
  const { t } = useTranslation("plugins");
  const [reason, setReason] = useState<PluginReportReason>("harmful");
  const [details, setDetails] = useState("");
  const [contact, setContact] = useState("");
  return (
    <form
      className="flex min-h-0 flex-1 flex-col"
      onSubmit={(event) => {
        event.preventDefault();
        onSend({ reason, details, contact });
      }}
    >
      <div className="mt-2 min-h-0 flex-1 space-y-5 overflow-y-auto pb-1">
        <p className="font-sans text-sm leading-6 text-fg-muted">{t("report.lead")}</p>
        <Select
          label={t("report.reasonLabel")}
          options={PLUGIN_REPORT_REASONS.map((value) => ({ value, label: t(`report.reason.${value}`) }))}
          value={reason}
          onChange={(value) => setReason(value as PluginReportReason)}
          disabled={sending}
        />
        <TextArea
          label={t("report.details")}
          value={details}
          maxLength={PLUGIN_REPORT_DETAILS_MAX}
          onChange={(event) => setDetails(event.target.value)}
          disabled={sending}
        />
        <TextField
          label={t("report.contact")}
          type="email"
          autoComplete="email"
          maxLength={254}
          value={contact}
          onChange={(event) => setContact(event.target.value)}
          disabled={sending}
        />
        <Caption className="block text-fg-muted">{t("report.privacy")}</Caption>
        {failed && <InlineError>{t("report.failed")}</InlineError>}
      </div>
      <div className="mt-5 flex flex-wrap justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={sending}>
          {t("report.cancel")}
        </Button>
        <Button type="submit" size="sm" disabled={sending} aria-busy={sending}>
          {t(sending ? "report.sending" : "report.send")}
        </Button>
      </div>
    </form>
  );
}
