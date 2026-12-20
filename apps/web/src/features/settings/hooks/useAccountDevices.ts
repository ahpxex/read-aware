/**
 * The account's device list, read from the relay while `active` (a relay
 * connection whose session the relay still honors), and the sign-out of
 * another device. Signing out THIS device is a disconnect — the caller runs
 * that through useSyncConnection, which also tears down the local credentials.
 */
import { useCallback, useEffect, useState } from "react";
import type { AccountDevice } from "@read-aware/core";
import { createLogger } from "../../../platform/logger";
import { RelayError } from "../../../platform/sync/relay-client";
import { syncRelayClient } from "../../../platform/sync/sync-scheduler";
import { orderAccountDevices } from "../lib/account-devices";

const log = createLogger("sync");

export type AccountDevicesState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; devices: AccountDevice[] }
  | { status: "failed"; error: unknown };

export function useAccountDevices(active: boolean) {
  const [state, setState] = useState<AccountDevicesState>({ status: "idle" });
  const [revision, setRevision] = useState(0);
  const [signingOut, setSigningOut] = useState<string | null>(null);

  useEffect(() => {
    if (!active) {
      setState({ status: "idle" });
      return;
    }
    let cancelled = false;
    // A reload keeps the rows it has; only the first read shows loading.
    setState((current) => (current.status === "ready" ? current : { status: "loading" }));
    syncRelayClient()
      .listDevices()
      .then(
        (devices) => {
          if (!cancelled) setState({ status: "ready", devices: orderAccountDevices(devices) });
        },
        (error: unknown) => {
          log.warn("device list fetch failed", error);
          if (!cancelled) setState({ status: "failed", error });
        },
      );
    return () => {
      cancelled = true;
    };
  }, [active, revision]);

  const reload = useCallback(() => setRevision((value) => value + 1), []);

  /** Sign another device out. Resolves once the list reflects it; rejects
   *  (already logged) when the relay refused, for the caller to report. */
  const signOut = useCallback(
    async (device: AccountDevice): Promise<void> => {
      setSigningOut(device.id);
      try {
        await syncRelayClient().signOutDevice(device.id);
      } catch (error) {
        // Already gone (signed out from elsewhere): the list catches up.
        if (!(error instanceof RelayError && error.status === 404)) {
          log.error("signing a device out failed", error);
          throw error;
        }
      } finally {
        setSigningOut(null);
      }
      setState((current) =>
        current.status === "ready"
          ? { status: "ready", devices: current.devices.filter((entry) => entry.id !== device.id) }
          : current,
      );
      reload();
    },
    [reload],
  );

  return { state, reload, signOut, signingOut };
}
