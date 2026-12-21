/**
 * Copy for a failed manual sync ("Sync now"): the same code mapping the sync
 * status row uses (`classifySyncError` → `describeSyncErrorCode`), so the toast
 * names the cause — offline, server down, quota, expired session — instead of
 * a bare "Sync error". Unclassifiable failures get `fallback`. The raw error
 * belongs in the log at the catch site.
 *
 * The backend decides the advice: the relay retries by itself and renews its
 * session by signing in again, while a plugin transport syncs only when asked
 * and keeps its credentials in the plugin's settings.
 */
import { ERR_SYNC_NETWORK, ERR_SYNC_RATE_LIMITED, ERR_SYNC_SERVER } from "@read-aware/core";
import { describeSyncErrorCode, type SyncBackend } from "@/i18n/describe-error";
import { classifySyncError } from "@/platform/sync/classify-sync-error";

export function describeSyncNowFailure(error: unknown, backend: SyncBackend, fallback: string): string {
  return describeSyncErrorCode(classifySyncError(error) ?? undefined, backend)?.body ?? fallback;
}

/** The settings keys a refused sign-in link request is told with. */
export type SignInLinkFailureKey =
  | "syncConnect.signIn.sendOffline"
  | "syncConnect.signIn.sendServer"
  | "syncConnect.signIn.sendRateLimited"
  | "syncConnect.signIn.sendFailed";

/**
 * Why a sign-in link was not sent, with the advice that fits: the network or
 * the server (try again, the address is fine), the server's limit on links
 * (wait), or else the address itself. The sync status copy for the same
 * causes promises automatic retries, which a one-off request never makes.
 */
export function signInLinkFailureKey(error: unknown): SignInLinkFailureKey {
  switch (classifySyncError(error)) {
    case ERR_SYNC_NETWORK:
      return "syncConnect.signIn.sendOffline";
    case ERR_SYNC_SERVER:
      return "syncConnect.signIn.sendServer";
    case ERR_SYNC_RATE_LIMITED:
      return "syncConnect.signIn.sendRateLimited";
    default:
      return "syncConnect.signIn.sendFailed";
  }
}
