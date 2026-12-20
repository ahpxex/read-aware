/**
 * The account's device list: every device signed in to the connected
 * ReadAware account, and signing one out. Shown only for a relay connection
 * the relay still honors — a plugin transport has no account, and a rejected
 * session cannot read the list (its Status row offers the sign-in instead).
 *
 * Signing out another device ends its session on the relay; it stops
 * syncing at once and shows itself signed out. Signing out THIS device is a
 * disconnect, the same as the account row's, so the local credentials go too.
 * The rows themselves are `AccountDevicesGroupView`.
 */
import { useState } from "react";
import type { AccountDevice } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { useTranslation } from "../../../i18n";
import { describeError, describeSyncErrorCode, type ErrorDescription } from "../../../i18n/describe-error";
import { isTauri } from "../../../platform/environment";
import { createLogger } from "../../../platform/logger";
import { classifySyncError } from "../../../platform/sync/classify-sync-error";
import { useAccountDevices } from "../hooks/useAccountDevices";
import { useSyncConnection } from "../hooks/useSyncConnection";
import { AccountDevicesGroupView, type AccountDevicesView } from "./AccountDevicesGroupView";

const log = createLogger("sync");

/** A failed relay request, in the words the sync status uses for its cause
 *  (offline, server down, signed out); null when the cause has none. */
function describeRelayCause(error: unknown): ErrorDescription | null {
  return describeSyncErrorCode(classifySyncError(error) ?? undefined, "relay");
}

export function AccountDevicesGroup() {
  const { t } = useTranslation(["settings", "common"]);
  const { toast } = useToast();
  const sync = useSyncConnection();
  const relayConnected = isTauri() && sync.connected && sync.connectedTransport === null;
  const active = relayConnected && sync.status.state !== "unauthenticated";
  const devices = useAccountDevices(active);
  const [confirming, setConfirming] = useState<AccountDevice | null>(null);

  if (!active) return null;

  let view: AccountDevicesView;
  if (devices.state.status === "ready") view = { status: "ready", devices: devices.state.devices };
  else if (devices.state.status === "failed") {
    const failure =
      describeRelayCause(devices.state.error) ??
      describeError(devices.state.error, { fallback: t("settings:accountDevices.loadFailed") });
    view = { status: "failed", message: failure.body, retryable: failure.retryable };
  } else view = { status: "loading" };

  const confirmSignOut = async () => {
    const device = confirming;
    if (!device) return;
    try {
      if (device.current) await sync.disconnect();
      else await devices.signOut(device);
      setConfirming(null);
    } catch (error) {
      log.error("device sign-out failed", error);
      setConfirming(null);
      toast({
        variant: "destructive",
        title: t("settings:accountDevices.signOutFailed"),
        description: describeRelayCause(error)?.body ?? t("common:errors.generic"),
      });
    }
  };

  return (
    <AccountDevicesGroupView
      devices={view}
      now={Date.now()}
      onRetry={devices.reload}
      confirming={confirming}
      signingOut={devices.signingOut !== null || sync.busy}
      onRequestSignOut={setConfirming}
      onCancelSignOut={() => setConfirming(null)}
      onConfirmSignOut={() => void confirmSignOut()}
    />
  );
}
