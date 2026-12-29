/**
 * The account's devices other than this one, for the sync page: the relay's
 * list while it answers, read again as syncs complete (a phone that signs in
 * shows up without leaving the page), and the last list it gave otherwise.
 */
import { useEffect, useEffectEvent, useRef } from "react";
import type { AccountDevice } from "@read-aware/core";
import { knownDevices, rememberDevices } from "@/platform/sync/known-devices";
import { useAccountDevices } from "./useAccountDevices";

/** Syncs follow each other within seconds while files go up; the list does not change that fast. */
const REREAD_MS = 60_000;

/**
 * `accountId` is the relay account this device is connected to, null without
 * one; `honored` is false once the relay refuses its session. Null while no
 * list was ever read for the account.
 */
export function useOtherDevices(
  accountId: string | null,
  honored: boolean,
  lastSyncAt: number | null,
): AccountDevice[] | null {
  const { state, reload } = useAccountDevices(accountId !== null && honored);
  const devices = state.status === "ready" ? state.devices : null;
  const readAt = useRef(0);

  useEffect(() => {
    if (accountId === null || devices === null) return;
    readAt.current = Date.now();
    rememberDevices(accountId, devices);
  }, [accountId, devices]);

  const reread = useEffectEvent(() => {
    if (devices !== null && Date.now() - readAt.current >= REREAD_MS) reload();
  });
  useEffect(() => reread(), [lastSyncAt]);

  if (accountId === null) return null;
  return (devices ?? knownDevices(accountId))?.filter((device) => !device.current) ?? null;
}
