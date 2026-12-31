/**
 * The shared error contract for every ReadAware layer.
 *
 * An `AppError` carries a stable machine-readable `code` ("domain/cause", e.g.
 * `fs/not-found`, `ai/rate-limited`) next to its developer-facing `message`.
 * UI code matches on the CODE and renders localized, actionable copy; the
 * message is for the log file and is never shown verbatim to the user.
 *
 * Rules of the contract:
 * - Codes are stable identifiers, not prose. Renaming one is a breaking change
 *   for every surface that matches on it (including persisted `errorCode`
 *   columns), so codes are only ever added.
 * - `retryable` means "the same action may succeed if simply tried again"
 *   (transient IO, rate limits, network). Surfaces use it to decide whether a
 *   retry affordance is honest — offering retry on a terminal failure is not.
 * - Unknown/unclassified failures normalize to a generic code instead of
 *   leaking raw text into presentation decisions.
 */

/** IPC rejection that carried no structured code (legacy `Result<T, String>`). */
export const ERR_IPC_UNKNOWN = "ipc/unknown";

/** Well-known codes produced by the desktop backend (see crates/store/src/error.rs). */
export const ERR_FS_NOT_FOUND = "fs/not-found";
export const ERR_FS_PERMISSION = "fs/permission";
export const ERR_FS_NO_SPACE = "fs/no-space";
export const ERR_DB_LOCKED = "db/locked";
export const ERR_DB_ERROR = "db/error";
/** Another ReadAware process on this device (the app and the `ra` CLI share
 *  one device id) already logged a different event at the same HLC stamp.
 *  Writers re-mint from the log frontier and retry before surfacing this. */
export const ERR_EVENT_HLC_CONFLICT = "event/hlc-conflict";
/** The library is open in another ReadAware process and this operation
 *  (migration, full restore, wipe) needs it alone. */
export const ERR_STORE_IN_USE = "store/in-use";
/** The library was written by a newer ReadAware than this build. */
export const ERR_STORE_SCHEMA_NEWER = "store/schema-newer";
export const ERR_SECRETS_UNAVAILABLE = "secrets/unavailable";
/** Local records were cleared, but file cleanup must finish before normal use. */
export const ERR_DATA_WIPE_INCOMPLETE = "data/wipe-incomplete";
/** Native full-backup preparation; never substitute a partial archive. */
export const ERR_BACKUP_INCOMPLETE = "backup/incomplete";
export const ERR_BACKUP_BUSY = "backup/busy";
export const ERR_BACKUP_CHANGED = "backup/changed";
export const ERR_BACKUP_CANCELLED = "backup/cancelled";
export const ERR_BACKUP_INVALID_ARCHIVE = "backup/invalid-archive";
export const ERR_BACKUP_UNLOCK_FAILED = "backup/unlock-failed";
export const ERR_BACKUP_PASSWORD_POLICY = "backup/password-policy";
export const ERR_BACKUP_RECOVERY_REQUIRED = "backup/recovery-required";
/** The chosen file is a retired v1 JSON library backup, which cannot be restored. */
export const ERR_BACKUP_LEGACY_FORMAT = "backup/legacy-format";
/** The backup was written by a newer ReadAware than this one; update to restore it. */
export const ERR_BACKUP_NEWER_VERSION = "backup/newer-version";
/** Invalid plugin service arguments or a bounded service payload over quota. */
export const ERR_PLUGIN_INVALID_ARGUMENT = "plugin/invalid-argument";
export const ERR_PLUGIN_QUOTA_EXCEEDED = "plugin/quota-exceeded";
export const ERR_PLUGIN_ASSET_CONFLICT = "plugin/asset-conflict";
/** Native plugin file management (src-tauri plugins.rs). */
export const ERR_PLUGIN_INVALID_PACKAGE = "plugin/invalid-package";
export const ERR_PLUGIN_BUILT_IN = "plugin/built-in";
export const ERR_PLUGIN_CANDIDATE_STALE = "plugin/candidate-stale";
export const ERR_PLUGIN_NO_PREVIOUS_VERSION = "plugin/no-previous-version";
/** A folder the reader handed to a plugin is not where it was: moved, deleted, or its disk is away. */
export const ERR_PLUGIN_FOLDER_UNAVAILABLE = "plugin/folder-unavailable";
/** The reader took the folder back from the plugin, or never handed it over. */
export const ERR_PLUGIN_FOLDER_TAKEN_BACK = "plugin/folder-taken-back";
/** A file in the folder is not the one the plugin last saw, so its write was refused. */
export const ERR_PLUGIN_FOLDER_FILE_CHANGED = "plugin/folder-file-changed";
/** The chosen folder holds the app's own data; no plugin may have it. */
export const ERR_PLUGIN_FOLDER_NOT_ALLOWED = "plugin/folder-not-allowed";
/** An installed plugin cannot activate on this app: it targets older host
 *  contracts (the plugin needs an update) or newer ones (the app does). */
export const ERR_PLUGIN_UPDATE_REQUIRED = "plugin/update-required";
export const ERR_PLUGIN_APP_UPDATE_REQUIRED = "plugin/app-update-required";
/** An uninstall removed the plugin's files but could not clear its data: it
 *  cannot run, and uninstalling it again finishes the job. */
export const ERR_PLUGIN_UNINSTALL_INCOMPLETE = "plugin/uninstall-incomplete";
/** The marketplace withdrew this plugin (harmful, or against its rules): it neither installs nor runs. */
export const ERR_PLUGIN_WITHDRAWN = "plugin/withdrawn";
/** The plugin is already being installed or updated; one install of a plugin runs at a time. */
export const ERR_PLUGIN_INSTALL_BUSY = "plugin/install-busy";
/** No marketplace mirror answered with the requested file (offline, timeout, HTTP error); trying again may work. */
export const ERR_PLUGIN_MARKETPLACE_UNREACHABLE = "plugin/marketplace-unreachable";
/** A mirror answered, but its registry is no listing this app can read; fetching it again returns the same. */
export const ERR_PLUGIN_MARKETPLACE_INVALID = "plugin/marketplace-invalid";
/** Native software update checks and installs (desktop and Android). */
export const ERR_UPDATE_UNAVAILABLE = "update/unavailable";
export const ERR_UPDATE_NOT_READY = "update/not-ready";
export const ERR_UPDATE_NETWORK = "update/network";
export const ERR_UPDATE_INVALID_RELEASE = "update/invalid-release";
export const ERR_UPDATE_INSTALL_FAILED = "update/install-failed";
/** The update is installed, but the app could not restart itself into it
 *  (the process plugin's relaunch rejected). Nothing needs downloading again:
 *  restarting again, or quitting and reopening, finishes the update. */
export const ERR_UPDATE_RESTART_FAILED = "update/restart-failed";
/** The operation exists only in the desktop app (a phone or tablet, or the browser preview,
 *  will never perform it). Not retryable; distinct from the transient `ui/unavailable`. */
export const ERR_DESKTOP_ONLY = "platform/desktop-only";
/** A write to a save target the native save dialog did not issue, or that expired. */
export const ERR_EXPORT_TARGET_INVALID = "export/target-invalid";
/** A book export named no books, too many, or malformed IDs. Not retryable as is. */
export const ERR_LIBRARY_INVALID_EXPORT = "library/invalid-export";
/** Another book export's dialog is open; only one runs at a time. Retry once it closes. */
export const ERR_LIBRARY_EXPORT_BUSY = "library/export-busy";
/** iPhone and iPad (src-tauri `apple_services`): the App Store did not answer, or does not sell this here. Trying again may work. */
export const ERR_APP_STORE_UNAVAILABLE = "app-store/unavailable";
/** The App Store took the request but no purchase came of it. Nothing was charged, or the transaction arrives later. */
export const ERR_APP_STORE_PURCHASE_FAILED = "app-store/purchase-failed";
/** The relay already gave this subscription to another ReadAware account; it stays there. */
export const ERR_APP_STORE_CLAIMED = "app-store/claimed-by-another";
/** The relay does not take the App Store's transaction for one of its plans. It stays unfinished, for a newer app or relay. */
export const ERR_APP_STORE_UNCONFIRMED = "app-store/unconfirmed";
/** The system's sign-in sheet (Sign in with Apple, or a website's sign-in) failed before it answered. */
export const ERR_SIGN_IN_SHEET_FAILED = "sign-in/sheet-failed";
/** The app chosen to receive selected text (an Android text processor) is no
 *  longer installed or cannot be opened. Not retryable: the app list refreshes. */
export const ERR_TEXT_SERVICE_UNAVAILABLE = "text-service/unavailable";

/** Sync/relay failure codes (classified in apps/web platform/sync). */
export const ERR_SYNC_NETWORK = "sync/network";
export const ERR_SYNC_SERVER = "sync/server";
export const ERR_SYNC_UNAUTHORIZED = "sync/unauthorized";
export const ERR_SYNC_MISDIRECTED = "sync/misdirected";
export const ERR_SYNC_PASSPHRASE = "sync/passphrase";
export const ERR_SYNC_QUOTA = "sync/quota";
/** The account's reading-data ceiling (long events' bodies, checkpoints) is
 *  full — a fair-use bound, apart from the plan's file storage `sync/quota`. */
export const ERR_SYNC_RECORD_QUOTA = "sync/record-quota";
export const ERR_SYNC_FILE_TOO_LARGE = "sync/file-too-large";
export const ERR_SYNC_REQUEST_TOO_LARGE = "sync/request-too-large";
/** The relay refused a blob for a reason with no more specific code (4xx). */
export const ERR_SYNC_REJECTED = "sync/rejected";
/** Manifest-only row: this device has no bytes to upload (bookkeeping state). */
export const ERR_SYNC_NO_LOCAL_BYTES = "sync/no-local-bytes";
export const ERR_SYNC_RATE_LIMITED = "sync/rate-limited";
/** The sync backend is a plugin transport that is not registered right now
 *  (plugin disabled, failed to start, or uninstalled). */
export const ERR_SYNC_TRANSPORT_UNAVAILABLE = "sync/transport-unavailable";
/** The plugin transport's endpoint no longer matches the connected one (its
 *  settings changed since connect) — the user must reconnect. */
export const ERR_SYNC_TRANSPORT_MISMATCH = "sync/transport-mismatch";

/** The device is still backfilling the pre-checkpoint log behind a snapshot
 *  bootstrap; full-log operations (rebuild, verify) wait for it. */
export const ERR_SYNC_LOG_INCOMPLETE = "sync/log-incomplete";
/** A projection checkpoint from another schema/format — ignored, never trusted. */
export const ERR_SYNC_CHECKPOINT_MISMATCH = "sync/checkpoint-mismatch";
/** A checkpoint operation's precondition failed (unconfirmed events, non-empty
 *  log, no cursor); the caller retries later, nothing is broken. */
export const ERR_SYNC_CHECKPOINT_PRECONDITION = "sync/checkpoint-precondition";
/** AI provider failure codes (classified in @read-aware/agent). */
export const ERR_AI_NOT_CONFIGURED = "ai/not-configured";
/** The reader has not allowed this device to send text to that AI service (iPhone and iPad ask first). */
export const ERR_AI_CONSENT_REQUIRED = "ai/consent-required";
/** BYOK public web search/fetch failures; separate from the model account. */
export const ERR_SEARCH_NOT_CONFIGURED = "search/not-configured";
export const ERR_SEARCH_AUTH = "search/auth";
export const ERR_SEARCH_ACCESS = "search/access";
export const ERR_SEARCH_RATE_LIMITED = "search/rate-limited";
export const ERR_SEARCH_NETWORK = "search/network";
export const ERR_SEARCH_TIMEOUT = "search/timeout";
export const ERR_SEARCH_CANCELLED = "search/cancelled";
export const ERR_SEARCH_INVALID_INPUT = "search/invalid-input";
export const ERR_SEARCH_PROVIDER = "search/provider";
export const ERR_SEARCH_FETCH_FAILED = "search/fetch-failed";
export const ERR_SEARCH_TOO_LARGE = "search/too-large";
export const ERR_AI_MEMORY_DISABLED = "ai/memory-disabled";
export const ERR_AI_CONTEXT_CHANGED = "ai/context-changed";
export const ERR_AI_INVALID_READING_CONTEXT = "ai/invalid-reading-context";
export const ERR_AI_AUTH = "ai/auth";
/** The provider accepted the credential but this account may not use the
 *  requested model: its plan, tier, region or project lacks access (HTTP 403). */
export const ERR_AI_ACCESS = "ai/access";
export const ERR_AI_RATE_LIMITED = "ai/rate-limited";
export const ERR_AI_QUOTA = "ai/quota";
export const ERR_AI_NETWORK = "ai/network";
export const ERR_AI_PROVIDER = "ai/provider";
export const ERR_AI_CONTEXT_OVERFLOW = "ai/context-overflow";
export const ERR_AI_UNKNOWN = "ai/unknown";
export const ERR_AI_REQUEST_CANCELLED = "ai/request-cancelled";
export const ERR_AI_REQUEST_TIMEOUT = "ai/request-timeout";
export const ERR_AI_BUSY = "ai/busy";

/** Imported font file is not a parseable/supported font. */
export const ERR_FONT_INVALID = "font/invalid";
/** Imported font file exceeds the size cap. */
export const ERR_FONT_TOO_LARGE = "font/too-large";
/** Byte release was requested for a font still in the registry. */
export const ERR_FONT_STILL_PRESENT = "font/still-present";
/** Projections are mid-rebuild; releasing files must wait for recovery. */
export const ERR_FONT_CLEANUP_STALE = "font/cleanup-stale";

/* Further codes native commands fail with, by domain. Each is made in crates/store or
 * apps/desktop/src-tauri, which say when; NATIVE_ERROR_CODES below lists every native code. */
/** Annotation pages, mutations and imports (crates/store `storage/annotation_*`, `kobo_annotations`). */
export const ERR_ANNOTATIONS_CONFLICT = "annotations/conflict";
export const ERR_ANNOTATIONS_IMPORT_TOO_LARGE = "annotations/import-too-large";
export const ERR_ANNOTATIONS_IMPORT_UNRECOGNIZED = "annotations/import-unrecognized";
export const ERR_ANNOTATIONS_INVALID_CURSOR = "annotations/invalid-cursor";
export const ERR_ANNOTATIONS_INVALID_INPUT = "annotations/invalid-input";
export const ERR_ANNOTATIONS_NOT_FOUND = "annotations/not-found";
export const ERR_ANNOTATIONS_READ_BUDGET_EXCEEDED = "annotations/read-budget-exceeded";
/** A restore whose backup and library hold different events under the same identity. */
export const ERR_BACKUP_CONFLICT = "backup/conflict";
/** A book file the native codec cannot read (`palm_book`, `book_archive`, `book_format`). */
export const ERR_BOOK_PARSE_FAILED = "book/parse-failed";
export const ERR_BOOK_UNSUPPORTED_FORMAT = "book/unsupported-format";
/** An invalid bookmark write (`storage/bookmarks`). */
export const ERR_BOOKMARKS_INVALID_INPUT = "bookmarks/invalid-input";
/** The plugin change feed (`storage/capability_changes`): a malformed query or a cursor that no longer applies. */
export const ERR_CHANGES_CURSOR_EXPIRED = "changes/cursor-expired";
export const ERR_CHANGES_CURSOR_SCOPE_CHANGED = "changes/cursor-scope-changed";
export const ERR_CHANGES_INVALID_QUERY = "changes/invalid-query";
/** A native failure with no more specific cause (validation, invariants, task plumbing): the generic copy covers it. */
export const ERR_INTERNAL = "internal";
/** Durable jobs (`storage/durable_jobs`). */
export const ERR_JOBS_CONFLICT = "jobs/conflict";
export const ERR_JOBS_INVALID_PLAN = "jobs/invalid-plan";
export const ERR_JOBS_NOT_FOUND = "jobs/not-found";
export const ERR_JOBS_QUOTA_EXCEEDED = "jobs/quota-exceeded";
/** Library reads and writes: books, covers, tags, metadata, file cleanup and exports (`storage/library*`, `book_metadata`, `book_export`). */
/** Who made a synced virtual book is not known yet: this device's log is still catching up. */
export const ERR_LIBRARY_BOOK_HISTORY_PENDING = "library/book-history-pending";
export const ERR_LIBRARY_BOOK_NOT_FOUND = "library/book-not-found";
export const ERR_LIBRARY_BOOK_REAPPEARED = "library/book-reappeared";
/** Where book files are kept (`storage/book_storage`): the folder is away, cannot be used, or has no room. */
export const ERR_LIBRARY_BOOK_STORAGE_FULL = "library/book-storage-full";
export const ERR_LIBRARY_BOOK_STORAGE_INVALID = "library/book-storage-invalid";
export const ERR_LIBRARY_BOOK_STORAGE_UNAVAILABLE = "library/book-storage-unavailable";
export const ERR_LIBRARY_CANCELLED = "library/cancelled";
export const ERR_LIBRARY_CLEANUP_STALE = "library/cleanup-stale";
export const ERR_LIBRARY_CONTENT_UNAVAILABLE = "library/content-unavailable";
export const ERR_LIBRARY_INVALID_CLEANUP_QUERY = "library/invalid-cleanup-query";
export const ERR_LIBRARY_INVALID_COVER = "library/invalid-cover";
export const ERR_LIBRARY_INVALID_INPUT = "library/invalid-input";
export const ERR_LIBRARY_INVALID_METADATA = "library/invalid-metadata";
export const ERR_LIBRARY_INVALID_QUERY = "library/invalid-query";
export const ERR_LIBRARY_INVALID_TAG = "library/invalid-tag";
/** A removed book cannot be kept yet: this device's log is still catching up. */
export const ERR_LIBRARY_RESTORE_UNAVAILABLE = "library/restore-unavailable";
export const ERR_LIBRARY_TOO_MANY_TAGS = "library/too-many-tags";
/** Memories, digests, classifications and the profile (`storage/memory_*`, `book_digest`, `book_classification`). */
export const ERR_MEMORY_CONFLICT = "memory/conflict";
export const ERR_MEMORY_FORGOTTEN_SUPPRESSED = "memory/forgotten-suppressed";
export const ERR_MEMORY_INPUT_BUDGET_EXCEEDED = "memory/input-budget-exceeded";
export const ERR_MEMORY_INVALID_INPUT = "memory/invalid-input";
export const ERR_MEMORY_INVALID_QUERY = "memory/invalid-query";
export const ERR_MEMORY_NOT_FOUND = "memory/not-found";
/** Plugin data, notifications and update recovery (`storage/plugin_*`, src-tauri `reminders`). */
export const ERR_PLUGIN_DATA_BUSY = "plugin/data-busy";
export const ERR_PLUGIN_NOTIFICATION_INVALID = "plugin/notification-invalid";
export const ERR_PLUGIN_NOTIFICATION_UNAVAILABLE = "plugin/notification-unavailable";
export const ERR_PLUGIN_RECOVERY_REQUIRED = "plugin/recovery-required";
/** The open book: gone from the library, or its derived text replaced under a read (`book_text`, `annotation_range`). */
export const ERR_READER_BOOK_NOT_FOUND = "reader/book-not-found";
export const ERR_READER_STALE_LOCATION = "reader/stale-location";
/** Reading time and statistics (`storage/reading_time`, `reading_snapshot`). */
export const ERR_READING_INVALID_TIME_QUERY = "reading/invalid-time-query";
export const ERR_READING_STATS_INVALID = "reading/stats-invalid";
export const ERR_READING_STATS_STALE = "reading/stats-stale";
export const ERR_READING_STATS_UNAVAILABLE = "reading/stats-unavailable";
/** Reminders and their system notifications (src-tauri `reminders`, crates/store `reminder_delivery`). */
export const ERR_REMINDERS_INVALID_INPUT = "reminders/invalid-input";
export const ERR_REMINDERS_NOT_FOUND = "reminders/not-found";
export const ERR_REMINDERS_PERMISSION_UNAVAILABLE = "reminders/permission-unavailable";
export const ERR_REMINDERS_SCHEDULE_FAILED = "reminders/schedule-failed";
/** A device setting the OS keeps (startup registration, external opens) that could not be read or written. */
export const ERR_SETTINGS_UNAVAILABLE = "settings/unavailable";
/** Installing the `ra` command (src-tauri `command_line_tool`): another program has the name, or the app runs from where it will not stay. */
export const ERR_COMMAND_LINE_TOOL_NAME_TAKEN = "command-line-tool/name-taken";
export const ERR_COMMAND_LINE_TOOL_APP_NOT_IN_PLACE = "command-line-tool/app-not-in-place";
/** Atomic commits (`storage/atomic_commit`). */
export const ERR_TRANSACTION_CONFLICT = "transaction/conflict";
export const ERR_TRANSACTION_INVALID_OPERATION = "transaction/invalid-operation";
export const ERR_TRANSACTION_QUOTA_EXCEEDED = "transaction/quota-exceeded";
/** A native operation the UI asked for that is unavailable here, aimed at something that changed, or superseded by a newer request. */
export const ERR_UI_INVALID_TARGET = "ui/invalid-target";
export const ERR_UI_SUPERSEDED = "ui/superseded";
export const ERR_UI_UNAVAILABLE = "ui/unavailable";

/**
 * Every code a native (Rust) command can fail with: what the IPC seam can hand the app as an
 * `IpcError` besides `ipc/unknown`. The desktop crate lists the same set in its IPC contract
 * (apps/desktop/src-tauri/ipc-contract.json), read from the Rust sources; `bun run lint`
 * (scripts/check-native-error-codes.ts) fails when the two differ. A new Rust code is declared
 * here first.
 */
export const NATIVE_ERROR_CODES: readonly string[] = [
  ERR_ANNOTATIONS_CONFLICT,
  ERR_ANNOTATIONS_IMPORT_TOO_LARGE,
  ERR_ANNOTATIONS_IMPORT_UNRECOGNIZED,
  ERR_ANNOTATIONS_INVALID_CURSOR,
  ERR_ANNOTATIONS_INVALID_INPUT,
  ERR_ANNOTATIONS_NOT_FOUND,
  ERR_ANNOTATIONS_READ_BUDGET_EXCEEDED,
  ERR_APP_STORE_PURCHASE_FAILED,
  ERR_APP_STORE_UNAVAILABLE,
  ERR_BACKUP_BUSY,
  ERR_BACKUP_CANCELLED,
  ERR_BACKUP_CHANGED,
  ERR_BACKUP_CONFLICT,
  ERR_BACKUP_INCOMPLETE,
  ERR_BACKUP_INVALID_ARCHIVE,
  ERR_BACKUP_LEGACY_FORMAT,
  ERR_BACKUP_NEWER_VERSION,
  ERR_BACKUP_PASSWORD_POLICY,
  ERR_BACKUP_RECOVERY_REQUIRED,
  ERR_BACKUP_UNLOCK_FAILED,
  ERR_BOOK_PARSE_FAILED,
  ERR_BOOK_UNSUPPORTED_FORMAT,
  ERR_BOOKMARKS_INVALID_INPUT,
  ERR_CHANGES_CURSOR_EXPIRED,
  ERR_CHANGES_CURSOR_SCOPE_CHANGED,
  ERR_CHANGES_INVALID_QUERY,
  ERR_COMMAND_LINE_TOOL_APP_NOT_IN_PLACE,
  ERR_COMMAND_LINE_TOOL_NAME_TAKEN,
  ERR_DATA_WIPE_INCOMPLETE,
  ERR_DB_ERROR,
  ERR_DB_LOCKED,
  ERR_EVENT_HLC_CONFLICT,
  ERR_EXPORT_TARGET_INVALID,
  ERR_FONT_CLEANUP_STALE,
  ERR_FONT_INVALID,
  ERR_FONT_STILL_PRESENT,
  ERR_FONT_TOO_LARGE,
  ERR_FS_NO_SPACE,
  ERR_FS_NOT_FOUND,
  ERR_FS_PERMISSION,
  ERR_INTERNAL,
  ERR_JOBS_CONFLICT,
  ERR_JOBS_INVALID_PLAN,
  ERR_JOBS_NOT_FOUND,
  ERR_JOBS_QUOTA_EXCEEDED,
  ERR_LIBRARY_BOOK_HISTORY_PENDING,
  ERR_LIBRARY_BOOK_NOT_FOUND,
  ERR_LIBRARY_BOOK_REAPPEARED,
  ERR_LIBRARY_BOOK_STORAGE_FULL,
  ERR_LIBRARY_BOOK_STORAGE_INVALID,
  ERR_LIBRARY_BOOK_STORAGE_UNAVAILABLE,
  ERR_LIBRARY_CANCELLED,
  ERR_LIBRARY_CLEANUP_STALE,
  ERR_LIBRARY_CONTENT_UNAVAILABLE,
  ERR_LIBRARY_INVALID_CLEANUP_QUERY,
  ERR_LIBRARY_INVALID_COVER,
  ERR_LIBRARY_INVALID_INPUT,
  ERR_LIBRARY_INVALID_METADATA,
  ERR_LIBRARY_INVALID_QUERY,
  ERR_LIBRARY_INVALID_TAG,
  ERR_LIBRARY_RESTORE_UNAVAILABLE,
  ERR_LIBRARY_TOO_MANY_TAGS,
  ERR_MEMORY_CONFLICT,
  ERR_MEMORY_FORGOTTEN_SUPPRESSED,
  ERR_MEMORY_INPUT_BUDGET_EXCEEDED,
  ERR_MEMORY_INVALID_INPUT,
  ERR_MEMORY_INVALID_QUERY,
  ERR_MEMORY_NOT_FOUND,
  ERR_PLUGIN_ASSET_CONFLICT,
  ERR_PLUGIN_BUILT_IN,
  ERR_PLUGIN_CANDIDATE_STALE,
  ERR_PLUGIN_DATA_BUSY,
  ERR_PLUGIN_FOLDER_FILE_CHANGED,
  ERR_PLUGIN_FOLDER_NOT_ALLOWED,
  ERR_PLUGIN_FOLDER_TAKEN_BACK,
  ERR_PLUGIN_FOLDER_UNAVAILABLE,
  ERR_PLUGIN_INVALID_ARGUMENT,
  ERR_PLUGIN_INVALID_PACKAGE,
  ERR_PLUGIN_NO_PREVIOUS_VERSION,
  ERR_PLUGIN_NOTIFICATION_INVALID,
  ERR_PLUGIN_NOTIFICATION_UNAVAILABLE,
  ERR_PLUGIN_QUOTA_EXCEEDED,
  ERR_PLUGIN_RECOVERY_REQUIRED,
  ERR_READER_BOOK_NOT_FOUND,
  ERR_READER_STALE_LOCATION,
  ERR_READING_INVALID_TIME_QUERY,
  ERR_READING_STATS_INVALID,
  ERR_READING_STATS_STALE,
  ERR_READING_STATS_UNAVAILABLE,
  ERR_REMINDERS_INVALID_INPUT,
  ERR_REMINDERS_NOT_FOUND,
  ERR_REMINDERS_PERMISSION_UNAVAILABLE,
  ERR_REMINDERS_SCHEDULE_FAILED,
  ERR_SEARCH_INVALID_INPUT,
  ERR_SEARCH_TOO_LARGE,
  ERR_SECRETS_UNAVAILABLE,
  ERR_SETTINGS_UNAVAILABLE,
  ERR_SIGN_IN_SHEET_FAILED,
  ERR_STORE_IN_USE,
  ERR_STORE_SCHEMA_NEWER,
  ERR_SYNC_CHECKPOINT_MISMATCH,
  ERR_SYNC_CHECKPOINT_PRECONDITION,
  ERR_SYNC_LOG_INCOMPLETE,
  ERR_TEXT_SERVICE_UNAVAILABLE,
  ERR_TRANSACTION_CONFLICT,
  ERR_TRANSACTION_INVALID_OPERATION,
  ERR_TRANSACTION_QUOTA_EXCEEDED,
  ERR_UI_INVALID_TARGET,
  ERR_UI_SUPERSEDED,
  ERR_UI_UNAVAILABLE,
  ERR_UPDATE_INSTALL_FAILED,
  ERR_UPDATE_INVALID_RELEASE,
  ERR_UPDATE_NETWORK,
  ERR_UPDATE_NOT_READY,
  ERR_UPDATE_UNAVAILABLE,
];

export type AppErrorOptions = {
  retryable?: boolean;
  cause?: unknown;
};

export class AppError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, options?: AppErrorOptions) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "AppError";
    this.code = code;
    this.retryable = options?.retryable ?? false;
  }
}

/**
 * The stable code of a thrown value, if it carries one. Matches any object
 * with a string `code` (AppError subclasses, but also plain rethrown shapes
 * that crossed a structured-clone or serialization boundary).
 */
export function errorCode(error: unknown): string | undefined {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === "string" && code.length > 0) return code;
  }
  return undefined;
}

/** Whether a thrown value declares itself worth retrying. Defaults to false. */
export function isRetryable(error: unknown): boolean {
  if (typeof error === "object" && error !== null && "retryable" in error) {
    return (error as { retryable: unknown }).retryable === true;
  }
  return false;
}

/**
 * Normalize an arbitrary thrown value into an `Error` without losing it:
 * non-Error values become the `cause` of a wrapper. Use at boundaries that
 * must hand a real Error to a logger or an error state.
 */
export function toError(value: unknown): Error {
  if (value instanceof Error) return value;
  return new Error(typeof value === "string" ? value : (JSON.stringify(value) ?? String(value)), {
    cause: value,
  });
}
