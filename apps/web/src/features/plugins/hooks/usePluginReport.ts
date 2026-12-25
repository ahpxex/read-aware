import { useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { useToast } from "@read-aware/ui";
import type { PluginReportReason } from "@read-aware/core";
import type { PluginText } from "@read-aware/plugin-types";
import { useTranslation } from "@/i18n";
import { hostShell } from "@/platform/environment";
import { createLogger } from "@/platform/logger";
import { createRelayClient } from "@/platform/sync/relay-client";
import { relayBaseUrl } from "@/platform/sync/sync-scheduler";

const log = createLogger("plugins");

export type ReportedPlugin = { id: string; name: PluginText; version: string };
export type PluginReportDraft = { reason: PluginReportReason; details: string; contact: string };

/** Reporting a plugin to the marketplace's keepers: ask, fill in, send. Needs no account. */
export function usePluginReport() {
  const { t } = useTranslation("plugins");
  const { toast } = useToast();
  // Outlives `open`, so the dialog keeps naming the plugin while it fades out.
  const [plugin, setPlugin] = useState<ReportedPlugin | null>(null);
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [failed, setFailed] = useState(false);

  const ask = (reported: ReportedPlugin) => {
    setPlugin(reported);
    setFailed(false);
    setOpen(true);
  };

  const cancel = () => {
    if (!sending) setOpen(false);
  };

  const send = async ({ reason, details, contact }: PluginReportDraft) => {
    if (!plugin || sending) return;
    setSending(true);
    setFailed(false);
    try {
      await createRelayClient({ baseUrl: relayBaseUrl(), session: () => null }).reportPlugin({
        pluginId: plugin.id,
        pluginVersion: plugin.version,
        reason,
        details: details.trim(),
        contact: contact.trim() || null,
        appVersion: await getVersion(),
        platform: hostShell().platform,
      });
      setOpen(false);
      toast({ description: t("report.sent"), variant: "success" });
    } catch (error) {
      log.error("plugin report failed", error);
      setFailed(true);
    } finally {
      setSending(false);
    }
  };

  return { plugin, open, sending, failed, ask, cancel, send };
}
