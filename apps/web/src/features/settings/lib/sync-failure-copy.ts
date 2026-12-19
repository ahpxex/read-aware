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
import { describeSyncErrorCode, type SyncBackend } from "../../../i18n/describe-error";
import { classifySyncError } from "../../../platform/sync/classify-sync-error";

export function describeSyncNowFailure(error: unknown, backend: SyncBackend, fallback: string): string {
  return describeSyncErrorCode(classifySyncError(error) ?? undefined, backend)?.body ?? fallback;
}
