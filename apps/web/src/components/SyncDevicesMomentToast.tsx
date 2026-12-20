/**
 * Mounted once inside the ToastProvider tree. The first sync after this
 * device connects to an account counts the account's devices
 * (platform/sync/device-presence) and announces it once; this says so,
 * quietly — a plain toast that dismisses itself, never on routine syncs.
 */
import { useEffect } from "react";
import { useToast } from "@read-aware/ui";
import { useTranslation } from "../i18n";
import { onAppEvent } from "../platform/app-events";

export function SyncDevicesMomentToast() {
  const { toast } = useToast();
  const { t } = useTranslation("common");
  useEffect(
    () =>
      onAppEvent("sync-devices-counted", ({ count }) => {
        toast({ description: t("syncMoments.devices", { count }) });
      }),
    [toast, t],
  );
  return null;
}
