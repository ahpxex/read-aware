import { useCallback, useSyncExternalStore } from "react";
import { useSetAtom } from "jotai";
import type { UserFontEntry } from "@/domain/fonts";
import { getUndecodableFonts, subscribeUndecodableFonts } from "@/platform/sync/font-hydrator";
import { getSyncStatusSnapshot, subscribeSyncStatus } from "@/platform/sync/sync-scheduler";
import { settingsOpenAtom, settingsSectionRequestAtom } from "@/state/ui";

/**
 * Where an imported font's file stands on this device:
 * - `here`     its bytes are stored here;
 * - `syncing`  sync is fetching it (or waiting for the importing device's upload);
 * - `sign-in`  no sync session can fetch it: this device is signed out, or its
 *              session was signed out elsewhere — signing in again brings it;
 * - `locked`   its synced file is sealed under a key this account does not
 *              hold (another account's, another passphrase's): nothing here opens it.
 */
export type UserFontDownload = "here" | "syncing" | "sign-in" | "locked";

/**
 * The download state of each imported font, from the sync status (is there a
 * session that can fetch at all?) and the font hydration's own findings (which
 * files came back undecryptable), plus the way to the page that fixes a
 * signed-out device.
 */
export function useUserFontDownloads() {
  const sync = useSyncExternalStore(subscribeSyncStatus, getSyncStatusSnapshot);
  const undecodable = useSyncExternalStore(subscribeUndecodableFonts, getUndecodableFonts);
  const setSettingsOpen = useSetAtom(settingsOpenAtom);
  const setSettingsSection = useSetAtom(settingsSectionRequestAtom);
  // A dead session waits for a sign-in; with no account connected nothing fetches either.
  const signedOut = sync.state === "unauthenticated" || !sync.accountConnected;

  const downloadOf = useCallback(
    (font: UserFontEntry): UserFontDownload =>
      font.bytesLocal ? "here" : undecodable.has(font.id) ? "locked" : signedOut ? "sign-in" : "syncing",
    [signedOut, undecodable],
  );

  const openAccount = useCallback(() => {
    setSettingsSection("account");
    setSettingsOpen(true);
  }, [setSettingsOpen, setSettingsSection]);

  return { downloadOf, openAccount };
}
