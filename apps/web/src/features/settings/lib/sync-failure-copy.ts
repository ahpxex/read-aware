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
import { i18n } from "@/i18n/instance";
import {
  describeSyncError,
  describeSyncErrorCode,
  type ErrorDescription,
  type SyncBackend,
} from "@/i18n/describe-error";
import { classifySyncError } from "@/platform/sync/classify-sync-error";

export function describeSyncNowFailure(error: unknown, backend: SyncBackend, fallback: string): string {
  return describeSyncErrorCode(classifySyncError(error) ?? undefined, backend)?.body ?? fallback;
}

/** The settings keys a plugin transport's failed check or connect is told with. */
type TransportCheckFailureKey =
  | "dataSync.transport.checkOffline"
  | "dataSync.transport.checkServer"
  | "dataSync.transport.checkRateLimited";

const TRANSPORT_CHECK_KEYS: Partial<Record<string, TransportCheckFailureKey>> = {
  [ERR_SYNC_NETWORK]: "dataSync.transport.checkOffline",
  [ERR_SYNC_SERVER]: "dataSync.transport.checkServer",
  [ERR_SYNC_RATE_LIMITED]: "dataSync.transport.checkRateLimited",
};

/**
 * Why a plugin transport's server could not be checked or connected to, in
 * the connect dialog's words. The status row's copy for a passing cause
 * (offline, server down, rate-limited) sends the reader to Sync now, which
 * the dialog does not have: there, trying again is its own button. Other
 * causes keep the row's copy, which already names the fix (the plugin's
 * settings for refused credentials) and says whether trying again helps.
 * Unclassifiable failures get `fallback`.
 */
export function describeTransportCheckFailure(error: unknown, fallback: string): ErrorDescription {
  const code = classifySyncError(error);
  const key = code ? TRANSPORT_CHECK_KEYS[code] : undefined;
  if (key) return { body: i18n.t(key, { ns: "settings" }), retryable: true };
  return describeSyncErrorCode(code ?? undefined, "transport") ?? describeSyncError(error, "transport", { fallback });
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

/** The settings keys a connect that failed after sign-in is told with. */
export type ConnectFailureKey =
  | "syncConnect.failed"
  | "syncConnect.failedServer"
  | "syncConnect.failedRateLimited"
  | "syncConnect.failedOther";

/**
 * Why the last step of connecting failed (storing the passphrase's key
 * material, or reading it back), with the advice that fits: the network,
 * the server being down or limiting requests, or another refusal whose
 * details are only in the log. A refused passphrase or recovery key is the
 * secret field's to say, not this.
 */
export function connectFailureKey(error: unknown): ConnectFailureKey {
  switch (classifySyncError(error)) {
    case ERR_SYNC_NETWORK:
      return "syncConnect.failed";
    case ERR_SYNC_SERVER:
      return "syncConnect.failedServer";
    case ERR_SYNC_RATE_LIMITED:
      return "syncConnect.failedRateLimited";
    default:
      return "syncConnect.failedOther";
  }
}

/** The settings keys a sign-in token that could not be checked yet is told with. */
export type TokenRetryKey =
  | "syncConnect.signIn.tokenRetry"
  | "syncConnect.signIn.tokenRetryServer"
  | "syncConnect.signIn.tokenRetryRateLimited";

/**
 * Why a sign-in token could not be checked although it may still be good
 * (it is kept for another try): the network, the server being down, or the
 * server limiting sign-in attempts. A token the relay rejected outright is
 * `syncConnect.signIn.tokenInvalid` instead.
 */
export function tokenRetryKey(error: unknown): TokenRetryKey {
  switch (classifySyncError(error)) {
    case ERR_SYNC_SERVER:
      return "syncConnect.signIn.tokenRetryServer";
    case ERR_SYNC_RATE_LIMITED:
      return "syncConnect.signIn.tokenRetryRateLimited";
    default:
      return "syncConnect.signIn.tokenRetry";
  }
}
