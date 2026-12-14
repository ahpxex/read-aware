/**
 * Copy for a failed manual sync ("Sync now"): the same code mapping the sync
 * status row uses (`classifySyncError` → `describeErrorCode`), so the toast
 * names the cause — offline, server down, quota, expired session — instead of
 * a bare "Sync error". Unclassifiable failures get `fallback`. The raw error
 * belongs in the log at the catch site.
 *
 * Only for actions the scheduler keeps retrying: the network/server copy says
 * "It will retry automatically", which is wrong for a one-shot connect step.
 */
import { describeErrorCode } from "../../../i18n/describe-error";
import { classifySyncError } from "../../../platform/sync/classify-sync-error";

export function describeSyncNowFailure(error: unknown, fallback: string): string {
  return describeErrorCode(classifySyncError(error) ?? undefined)?.body ?? fallback;
}
