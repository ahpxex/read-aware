/**
 * The header's sync indicator. It is on screen only while a sync is actually
 * happening, and only once a cycle has run long enough to notice
 * (`useSyncIndicatorVisible`): near-instant doorbell cycles stay invisible,
 * and errors, idle, disconnected and a run waiting for its server say nothing here — their account lives in
 * Settings → Data & Sync, or on a transport's plugin page. Both backends run
 * through the same scheduler snapshot, so a plugin transport (WebDAV) shows
 * here exactly like the relay.
 *
 * An open popover keeps the chip mounted when the cycle ends under it, so the
 * panel the reader is looking at does not vanish. Appearing is announced
 * once, politely, through a live region that stays mounted (a region that
 * mounts together with its text is not reliably read).
 *
 * This half decides whether the chip appears and what its button does; the
 * chip itself is `SyncIndicatorView`.
 */
import { useState } from "react";
import { useSetAtom } from "jotai";
import { useTranslation } from "@/i18n";
import { findSyncTransport } from "@/platform/sync/transport-registry";
import { settingsOpenAtom, settingsSectionRequestAtom } from "@/state/ui";
import { useBlobBookTitle } from "../hooks/useBlobBookTitle";
import { useSyncIndicatorVisible } from "../hooks/useSyncIndicatorVisible";
import { useSyncBacklog, useSyncStatus } from "../hooks/useSyncStatus";
import { syncMoving } from "../lib/sync-progress";
import { SyncIndicatorView } from "./SyncIndicatorView";

export function SyncIndicator() {
  const { t } = useTranslation("settings");
  const status = useSyncStatus();
  const syncing = syncMoving(status);
  const visible = useSyncIndicatorVisible(syncing);
  const [open, setOpen] = useState(false);
  const backlog = useSyncBacklog(open);
  const movingTitle = useBlobBookTitle(syncing ? (status.progress?.blobKey ?? null) : null);
  const setSettingsOpen = useSetAtom(settingsOpenAtom);
  const setSectionRequest = useSetAtom(settingsSectionRequestAtom);

  const openSettings = () => {
    // A transport's status, sync control and disconnect live on its plugin's
    // page; Data & Sync only points there. A transport whose plugin is gone
    // has no page, and Data & Sync offers the disconnect instead.
    const transport =
      status.backend === "transport" && status.transportRef ? findSyncTransport(status.transportRef) : null;
    setOpen(false);
    setSectionRequest(transport ? `plugin:${transport.pluginId}` : "dataSync");
    setSettingsOpen(true);
  };

  return (
    <>
      <span aria-live="polite" className="sr-only">
        {visible ? t("dataSync.syncStatus.syncing") : ""}
      </span>
      {(visible || open) && (
        <SyncIndicatorView
          status={status}
          backlog={backlog.value}
          backlogError={backlog.error}
          movingTitle={movingTitle}
          open={open}
          onOpenChange={setOpen}
          onOpenSettings={openSettings}
        />
      )}
    </>
  );
}
