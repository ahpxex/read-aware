/**
 * The single mapping from thrown failures to user-facing copy.
 *
 * Every surface that shows an error — toast, inline block, fallback screen —
 * goes through here. The contract (see packages/core errors.ts):
 *
 * - A recognized stable code renders localized, actionable copy.
 * - Anything else renders the caller's localized fallback (or the generic
 *   line). Raw `error.message` NEVER reaches the user; it belongs in the file
 *   log (`createLogger(...).error(...)` at the failure site) where the
 *   diagnostics bundle picks it up.
 * - `retryable` is honest advice for the surface's affordances: true means
 *   "the same action may simply work next time".
 * - `action` names the fix surface when one exists (e.g. AI key problems →
 *   Settings → AI); surfaces decide how to render it.
 *
 * Callers must have the `common` namespace loaded (add it to
 * `useTranslation([...])`).
 */
import type common from "./locales/en/common.json";
import { i18n } from "./instance";
import {
  ERR_PLUGIN_INVALID_ARGUMENT,
  ERR_PLUGIN_QUOTA_EXCEEDED,
  ERR_PLUGIN_ASSET_CONFLICT,
  ERR_PLUGIN_INVALID_PACKAGE,
  ERR_PLUGIN_BUILT_IN,
  ERR_PLUGIN_CANDIDATE_STALE,
  ERR_PLUGIN_NO_PREVIOUS_VERSION,
  ERR_PLUGIN_FOLDER_UNAVAILABLE,
  ERR_PLUGIN_FOLDER_TAKEN_BACK,
  ERR_PLUGIN_FOLDER_FILE_CHANGED,
  ERR_PLUGIN_FOLDER_NOT_ALLOWED,
  ERR_PLUGIN_UPDATE_REQUIRED,
  ERR_PLUGIN_APP_UPDATE_REQUIRED,
  ERR_UPDATE_UNAVAILABLE,
  ERR_UPDATE_NOT_READY,
  ERR_UPDATE_NETWORK,
  ERR_UPDATE_INVALID_RELEASE,
  ERR_UPDATE_INSTALL_FAILED,
  ERR_UPDATE_RESTART_FAILED,
  ERR_EXPORT_TARGET_INVALID,
  ERR_TEXT_SERVICE_UNAVAILABLE,
  ERR_SYNC_FILE_TOO_LARGE,
  ERR_SYNC_MISDIRECTED,
  ERR_SYNC_NETWORK,
  ERR_SYNC_PASSPHRASE,
  ERR_SYNC_QUOTA,
  ERR_SYNC_RECORD_QUOTA,
  ERR_SYNC_RATE_LIMITED,
  ERR_SYNC_NO_LOCAL_BYTES,
  ERR_SYNC_REJECTED,
  ERR_SYNC_REQUEST_TOO_LARGE,
  ERR_SYNC_SERVER,
  ERR_SYNC_TRANSPORT_MISMATCH,
  ERR_SYNC_LOG_INCOMPLETE,
  ERR_SYNC_CHECKPOINT_MISMATCH,
  ERR_SYNC_CHECKPOINT_PRECONDITION,
  ERR_SYNC_TRANSPORT_UNAVAILABLE,
  ERR_SYNC_UNAUTHORIZED,
  ERR_AI_AUTH,
  ERR_AI_ACCESS,
  ERR_AI_CONTEXT_OVERFLOW,
  ERR_AI_NETWORK,
  ERR_AI_NOT_CONFIGURED,
  ERR_AI_MEMORY_DISABLED,
  ERR_AI_CONTEXT_CHANGED,
  ERR_AI_INVALID_READING_CONTEXT,
  ERR_AI_PROVIDER,
  ERR_AI_QUOTA,
  ERR_AI_RATE_LIMITED,
  ERR_AI_UNKNOWN,
  ERR_AI_REQUEST_CANCELLED,
  ERR_AI_REQUEST_TIMEOUT,
  ERR_AI_BUSY,
  ERR_DB_ERROR,
  ERR_EVENT_HLC_CONFLICT,
  ERR_STORE_IN_USE,
  ERR_STORE_SCHEMA_NEWER,
  ERR_DB_LOCKED,
  ERR_FS_NOT_FOUND,
  ERR_FS_NO_SPACE,
  ERR_FS_PERMISSION,
  ERR_SECRETS_UNAVAILABLE,
  ERR_AI_CONSENT_REQUIRED,
  ERR_APP_STORE_CLAIMED,
  ERR_APP_STORE_PURCHASE_FAILED,
  ERR_APP_STORE_UNAVAILABLE,
  ERR_APP_STORE_UNCONFIRMED,
  ERR_PLUGIN_WITHDRAWN,
  ERR_SIGN_IN_SHEET_FAILED,
  errorCode,
  isRetryable,
} from "@read-aware/core";

/**
 * `update-plugin`: install the plugin's newer release; `update-app`: update
 * ReadAware. Sync: `open-account` signs in again or into the right account
 * (Settings → Account); `see-plan` is the plan and its limits, also on the
 * Account page; `open-transport-settings` is a sync plugin's own settings
 * page, which holds its server, credentials and connection.
 */
export type ErrorAction =
  "open-ai-settings" | "update-plugin" | "update-app" | "open-account" | "see-plan" | "open-transport-settings";

export type ErrorDescription = {
  /** Localized, user-facing sentence. Never raw error text. */
  body: string;
  /** Whether simply trying the same action again is honest advice. */
  retryable: boolean;
  /** The fix surface to offer, when one exists. */
  action?: ErrorAction;
};

/** Keyed against the en catalog so a missing entry fails the typecheck. */
type ErrorCopyKey = keyof (typeof common)["errors"] & string;

type CopyEntry = {
  key: ErrorCopyKey;
  retryable: boolean;
  action?: ErrorAction;
};

const AI_SETTINGS: ErrorAction = "open-ai-settings";
const ACCOUNT: ErrorAction = "open-account";
const PLAN: ErrorAction = "see-plan";
const TRANSPORT_SETTINGS: ErrorAction = "open-transport-settings";

/**
 * Copy by code. A code left out renders the generic line or the caller's
 * fallback; only a code no person reads may be left out (`internal` and
 * `ipc/unknown`, whose copy the generic line is; the plugin runtime's
 * protocol), each listed with its reason in `error-copy-completeness.test.ts`, which fails for any other code
 * the app or its native side can throw (native: `NATIVE_ERROR_CODES`).
 */
const CODE_COPY: Record<string, CopyEntry> = {
  "search/not-configured": { key: "searchNotConfigured", retryable: false, action: AI_SETTINGS },
  "search/auth": { key: "searchAuth", retryable: false, action: AI_SETTINGS },
  "search/access": { key: "searchAccess", retryable: false },
  "search/rate-limited": { key: "searchRateLimited", retryable: true },
  "search/network": { key: "searchNetwork", retryable: true },
  "search/timeout": { key: "searchTimeout", retryable: true },
  "search/cancelled": { key: "searchCancelled", retryable: false },
  "search/invalid-input": { key: "searchInvalidInput", retryable: false },
  "search/provider": { key: "searchProvider", retryable: true },
  "search/fetch-failed": { key: "searchFetchFailed", retryable: false },
  "search/too-large": { key: "searchTooLarge", retryable: false },
  "data/wipe-incomplete": { key: "dataWipeIncomplete", retryable: false },
  "backup/invalid-archive": { key: "backupInvalidArchive", retryable: false },
  "backup/unlock-failed": { key: "backupUnlockFailed", retryable: false },
  "backup/password-policy": { key: "backupPasswordPolicy", retryable: false },
  "backup/legacy-format": { key: "backupLegacyFormat", retryable: false },
  "backup/newer-version": { key: "backupNewerVersion", retryable: false },
  "backup/incomplete": { key: "backupIncomplete", retryable: false },
  "backup/recovery-required": { key: "backupRecoveryRequired", retryable: false },
  "backup/busy": { key: "backupBusy", retryable: true },
  "backup/changed": { key: "backupChanged", retryable: true },
  "backup/conflict": { key: "backupConflict", retryable: false },
  "backup/cancelled": { key: "backupCancelled", retryable: false },
  "ai/invalid-capability-query": { key: "capabilityQueryInvalid", retryable: false },
  "ai/capability-catalog-changed": { key: "capabilityCatalogChanged", retryable: false },
  "ai/capability-catalog-unavailable": { key: "capabilityCatalogUnavailable", retryable: false },
  "memory/invalid-query": { key: "memoryInvalidQuery", retryable: false },
  "memory/invalid-input": { key: "memoryInvalidInput", retryable: false },
  "memory/not-found": { key: "memoryNotFound", retryable: false },
  "memory/conflict": { key: "memoryConflict", retryable: false },
  "memory/unavailable": { key: "memoryUnavailable", retryable: false },
  "memory/observer-limit": { key: "memoryObserverLimit", retryable: false },
  "memory/task-limit": { key: "memoryTaskLimit", retryable: true },
  "memory/task-not-found": { key: "memoryTaskNotFound", retryable: false },
  "memory/observation-failed": { key: "memoryObservationFailed", retryable: true },
  "memory/cancelled": { key: "memoryCancelled", retryable: false },
  "memory/forbidden": { key: "memoryForbidden", retryable: false },
  "ui/invalid-target": { key: "workspaceInvalid", retryable: false },
  "ui/target-not-found": { key: "workspaceMissing", retryable: false },
  "ui/superseded": { key: "workspaceChanged", retryable: false },
  "ui/unavailable": { key: "workspaceUnavailable", retryable: true },
  "platform/desktop-only": { key: "desktopOnly", retryable: false },
  "ui/timeout": { key: "workspaceTimeout", retryable: true },
  "ui/reading-permission": { key: "workspaceReadingPermission", retryable: false },
  "ui/observer-limit": { key: "workspaceObserverLimit", retryable: false },
  "settings/observer-limit": { key: "settingsObserverLimit", retryable: false },
  "settings/unavailable": { key: "settingsUnavailable", retryable: true },
  "command-line-tool/name-taken": { key: "commandLineToolNameTaken", retryable: false },
  "command-line-tool/app-not-in-place": { key: "commandLineToolAppNotInPlace", retryable: false },
  "reading/invalid-time-query": { key: "readingTimeInvalid", retryable: false },
  "reading/stats-stale": { key: "readingTimeStale", retryable: true },
  "reading/stats-invalid": { key: "readingTimeUnavailable", retryable: false },
  "reading/stats-unavailable": { key: "readingTimeUnavailable", retryable: true },
  "reading/stats-observer-limit": { key: "readingTimeLimit", retryable: false },
  "library/invalid-removal": { key: "bookRemovalInvalid", retryable: false },
  "library/invalid-export": { key: "bookExportInvalid", retryable: false },
  "library/export-busy": { key: "bookExportBusy", retryable: true },
  "library/folder-too-large": { key: "bookFolderTooLarge", retryable: false },
  "library/invalid-cleanup-query": { key: "bookCleanupInvalid", retryable: false },
  "library/cleanup-stale": { key: "bookCleanupStale", retryable: true },
  "library/removal-cleanup-pending": { key: "bookRemovalCleanupPending", retryable: false },
  "library/book-reappeared": { key: "bookRemovalReappeared", retryable: false },
  "library/restore-unavailable": { key: "bookRestoreUnavailable", retryable: true },
  "library/book-history-pending": { key: "bookHistoryPending", retryable: true },
  "library/cancelled": { key: "bookSearchCancelled", retryable: false },
  "library/invalid-query": { key: "bookSearchInvalid", retryable: false },
  "library/invalid-cursor": { key: "bookSearchCursorInvalid", retryable: false },
  "library/invalid-input": { key: "bookTextInvalidInput", retryable: false },
  "library/invalid-range": { key: "bookRangeInvalid", retryable: false },
  "library/range-not-found": { key: "bookRangeMissing", retryable: false },
  "library/range-ambiguous": { key: "bookRangeAmbiguous", retryable: false },
  "library/range-unsupported": { key: "bookRangeUnsupported", retryable: false },
  "library/range-forbidden": { key: "bookRangeForbidden", retryable: false },
  "library/book-not-found": { key: "bookNotFound", retryable: false },
  "reader/book-not-found": { key: "bookNotFound", retryable: false },
  "library/invalid-metadata": { key: "bookMetadataInvalid", retryable: false },
  "library/invalid-tag": { key: "tagInvalid", retryable: false },
  "library/too-many-tags": { key: "tooManyTags", retryable: false },
  "library/invalid-cover": { key: "coverInvalid", retryable: false },
  "plugin/recovery-required": { key: "pluginRecoveryRequired", retryable: false },
  // Raised by an update, a backup or a book-access change, and shown by settings saves, the
  // on/off toggle, uninstall, book access and backups alike: its copy names no cause or action.
  "plugin/data-busy": { key: "pluginDataBusy", retryable: true },
  "plugin/uninstall-incomplete": { key: "pluginUninstallIncomplete", retryable: false },
  "plugin/install-busy": { key: "pluginInstallBusy", retryable: true },
  "plugin/marketplace-unreachable": { key: "pluginMarketplaceUnreachable", retryable: true },
  "plugin/marketplace-invalid": { key: "pluginMarketplaceInvalid", retryable: false },
  "transaction/conflict": { key: "transactionConflict", retryable: false },
  "changes/cursor-expired": { key: "changesExpired", retryable: false },
  "changes/cursor-scope-changed": { key: "changesScopeChanged", retryable: false },
  "changes/invalid-query": { key: "changesInvalid", retryable: false },
  "changes/unavailable": { key: "changesUnavailable", retryable: false },
  "jobs/unstable-source": { key: "jobsUnstableSource", retryable: false },
  // Saved (durable) tasks fail to the agent's tools and plugin jobs; a failed
  // tool step shows the reader this copy (ChatToolStep).
  "jobs/conflict": { key: "jobsConflict", retryable: false },
  "jobs/forbidden": { key: "jobsForbidden", retryable: false },
  "jobs/interrupted": { key: "jobsInterrupted", retryable: false },
  "jobs/invalid-plan": { key: "jobsInvalidPlan", retryable: false },
  "jobs/not-found": { key: "jobsNotFound", retryable: false },
  "jobs/quota-exceeded": { key: "jobsQuotaExceeded", retryable: false },
  "jobs/unavailable": { key: "jobsUnavailable", retryable: false },
  "transaction/invalid-operation": { key: "transactionInvalid", retryable: false },
  "transaction/preview-expired": { key: "transactionPreviewExpired", retryable: false },
  "transaction/receipt-missing": { key: "transactionReceiptMissing", retryable: false },
  "transaction/quota-exceeded": { key: "transactionQuota", retryable: false },
  "transaction/no-changes": { key: "transactionNoChanges", retryable: false },
  "plugin/permission-denied": { key: "pluginServiceForbidden", retryable: false },
  "plugin/service-unavailable": { key: "pluginServiceUnavailable", retryable: false },
  "plugin/service-forbidden": { key: "pluginServiceForbidden", retryable: false },
  "plugin/service-cycle": { key: "pluginServiceCycle", retryable: false },
  "plugin/service-timeout": { key: "pluginServiceTimeout", retryable: false },
  "plugin/service-result-invalid": { key: "pluginServiceResultInvalid", retryable: false },
  "plugin/service-failed": { key: "pluginServiceFailed", retryable: false },
  "plugin/service-data-changed": { key: "pluginServiceDataChanged", retryable: false },
  "plugin/object-access-denied": { key: "pluginObjectAccessDenied", retryable: false },
  "plugin/settings-stale": { key: "pluginSettingsStale", retryable: false },
  "plugin/action-disabled": { key: "pluginActionDisabled", retryable: false },
  [ERR_PLUGIN_INVALID_ARGUMENT]: { key: "pluginInvalidArgument", retryable: false },
  [ERR_PLUGIN_ASSET_CONFLICT]: { key: "pluginAssetConflict", retryable: false },
  [ERR_PLUGIN_QUOTA_EXCEEDED]: { key: "pluginQuotaExceeded", retryable: false },
  [ERR_PLUGIN_INVALID_PACKAGE]: { key: "pluginInvalidPackage", retryable: false },
  [ERR_PLUGIN_BUILT_IN]: { key: "pluginBuiltIn", retryable: false },
  [ERR_PLUGIN_CANDIDATE_STALE]: { key: "pluginCandidateStale", retryable: false },
  [ERR_PLUGIN_NO_PREVIOUS_VERSION]: { key: "pluginNoPreviousVersion", retryable: false },
  [ERR_PLUGIN_UPDATE_REQUIRED]: { key: "pluginUpdateRequired", retryable: false, action: "update-plugin" },
  [ERR_PLUGIN_APP_UPDATE_REQUIRED]: { key: "pluginAppUpdateRequired", retryable: false, action: "update-app" },
  "plugin/object-access-state-invalid": { key: "pluginObjectAccessStateInvalid", retryable: false },
  [ERR_UPDATE_UNAVAILABLE]: { key: "updateUnavailable", retryable: false },
  [ERR_UPDATE_NOT_READY]: { key: "updateNotReady", retryable: false },
  [ERR_UPDATE_NETWORK]: { key: "updateNetwork", retryable: true },
  [ERR_UPDATE_INVALID_RELEASE]: { key: "updateInvalidRelease", retryable: false },
  [ERR_UPDATE_INSTALL_FAILED]: { key: "updateInstallFailed", retryable: false },
  // Installed already: restarting again (or quitting and reopening) finishes it.
  [ERR_UPDATE_RESTART_FAILED]: { key: "updateRestartFailed", retryable: true },
  [ERR_EXPORT_TARGET_INVALID]: { key: "exportTargetInvalid", retryable: false },
  [ERR_TEXT_SERVICE_UNAVAILABLE]: { key: "textServiceUnavailable", retryable: false },
  "plugin/network-denied": { key: "pluginNetworkDenied", retryable: false },
  "plugin/network-redirect": { key: "pluginNetworkRedirect", retryable: false },
  "plugin/network-busy": { key: "pluginNetworkBusy", retryable: true },
  "plugin/network-rate-limited": { key: "pluginNetworkRateLimited", retryable: true },
  "plugin/notification-rate-limited": { key: "pluginNotificationRateLimited", retryable: true },
  "plugin/notification-unavailable": { key: "pluginNotificationUnavailable", retryable: true },
  "plugin/notification-invalid": { key: "pluginNotificationInvalid", retryable: false },
  // Its disk may be back, or the folder where it was.
  [ERR_PLUGIN_FOLDER_UNAVAILABLE]: { key: "pluginFolderUnavailable", retryable: true },
  [ERR_PLUGIN_FOLDER_TAKEN_BACK]: { key: "pluginFolderTakenBack", retryable: false },
  [ERR_PLUGIN_FOLDER_FILE_CHANGED]: { key: "pluginFolderFileChanged", retryable: false },
  [ERR_PLUGIN_FOLDER_NOT_ALLOWED]: { key: "pluginFolderNotAllowed", retryable: false },
  "plugin/network-failed": { key: "pluginNetworkFailed", retryable: true },
  "plugin/http-auth": { key: "pluginHttpAuth", retryable: false },
  "plugin/http-not-found": { key: "pluginHttpNotFound", retryable: false },
  "plugin/http-rate-limited": { key: "pluginHttpRateLimited", retryable: true },
  "plugin/http-server": { key: "pluginHttpServer", retryable: true },
  "plugin/http-rejected": { key: "pluginHttpRejected", retryable: false },
  [ERR_AI_REQUEST_CANCELLED]: { key: "aiRequestCancelled", retryable: false },
  [ERR_AI_REQUEST_TIMEOUT]: { key: "aiRequestTimeout", retryable: false },
  "ai/budget-exceeded": { key: "aiOutputBudget", retryable: false },
  "ai/input-budget-exceeded": { key: "aiInputBudget", retryable: false },
  "ai/image-unsupported": { key: "aiImageUnsupported", retryable: false },
  "ai/invalid-image": { key: "aiImageInvalid", retryable: false },
  "ai/image-budget-exceeded": { key: "aiImageBudget", retryable: false },
  "library/content-budget-exceeded": { key: "bookContentBudget", retryable: false },
  "library/book-storage-unavailable": { key: "bookStorageUnavailable", retryable: true },
  "library/book-storage-invalid": { key: "bookStorageInvalid", retryable: false },
  "library/book-storage-full": { key: "bookStorageFull", retryable: false },
  "library/content-unavailable": { key: "bookContentUnavailable", retryable: false },
  [ERR_AI_BUSY]: { key: "aiBusy", retryable: true },
  "ai/invalid-interaction": { key: "aiInvalidInteraction", retryable: false },
  "plugin/network-closed": { key: "pluginNetworkClosed", retryable: false },
  "plugin/network-read-invalid": { key: "pluginNetworkReadInvalid", retryable: false },
  "plugin/network-timeout": { key: "pluginNetworkTimeout", retryable: false },
  "plugin/payload-too-large": { key: "pluginNetworkBodyTooLarge", retryable: false },
  "library/text-extraction-failed": { key: "bookTextExtractionFailed", retryable: true },
  "library/text-unsupported": { key: "bookTextUnsupported", retryable: false },
  "library/text-timeout": { key: "bookTextTimeout", retryable: true },
  "library/text-cancelled": { key: "bookTextCancelled", retryable: false },
  "library/text-busy": { key: "bookTextBusy", retryable: true },
  "library/text-task-not-found": { key: "bookTextTaskNotFound", retryable: false },
  "library/text-task-limit": { key: "bookTextTaskLimit", retryable: true },
  "settings/invalid-shortcut": { key: "settingsInvalidShortcut", retryable: false },
  "settings/options-invalid": { key: "settingsOptionsInvalid", retryable: false },
  "settings/options-forbidden": { key: "settingsOptionsForbidden", retryable: false },
  "settings/forbidden": { key: "settingsForbidden", retryable: false },
  "settings/options-stale": { key: "settingsOptionsStale", retryable: false },
  "settings/options-unavailable": { key: "settingsOptionsUnavailable", retryable: true },
  "settings/font-enumeration-failed": { key: "settingsFontEnumerationFailed", retryable: true },
  "font/invalid": { key: "fontInvalid", retryable: false },
  "font/too-large": { key: "fontTooLarge", retryable: false },
  "font/still-present": { key: "fontStillPresent", retryable: false },
  "font/cleanup-stale": { key: "fontCleanupStale", retryable: true },
  "settings/shortcut-conflict": { key: "settingsShortcutConflict", retryable: false },
  "reader/playback-failed": { key: "readerPlaybackFailed", retryable: true },
  // Reader control answers the agent's tools, plugins and the reader's own
  // actions; a failed tool step shows the reader this copy (ChatToolStep).
  "reader/invalid-target": { key: "readerInvalidTarget", retryable: false },
  "reader/no-history": { key: "readerNoHistory", retryable: false },
  "reader/no-session": { key: "readerNoSession", retryable: false },
  "reader/out-of-scope": { key: "readerOutOfScope", retryable: false },
  "reader/render-failed": { key: "readerRenderFailed", retryable: true },
  "reader/stale-location": { key: "readerStaleLocation", retryable: false },
  "reader/superseded": { key: "readerSuperseded", retryable: false },
  "reader/target-not-found": { key: "readerTargetNotFound", retryable: false },
  "reader/timeout": { key: "readerTimeout", retryable: true },
  "reader/unavailable": { key: "readerUnavailable", retryable: true },
  "reader/segmentation-failed": { key: "readerSegmentationFailed", retryable: true },
  "annotations/conflict": { key: "annotationConflict", retryable: false },
  "annotations/unavailable": { key: "annotationUnavailable", retryable: false },
  "annotations/observer-limit": { key: "annotationObserverLimit", retryable: false },
  "memory/forgotten-suppressed": { key: "memoryForgottenSuppressed", retryable: false },
  "memory/input-budget-exceeded": { key: "memoryInputBudgetExceeded", retryable: false },
  "memory/output-budget-exceeded": { key: "memoryOutputBudgetExceeded", retryable: false },
  "annotations/read-budget-exceeded": { key: "annotationReadBudgetExceeded", retryable: false },
  "annotations/observation-failed": { key: "annotationObservationFailed", retryable: true },
  "annotations/cancelled": { key: "annotationCancelled", retryable: false },
  "annotations/not-found": { key: "annotationNotFound", retryable: false },
  "annotations/invalid-input": { key: "annotationInvalidInput", retryable: false },
  "annotations/import-unrecognized": { key: "annotationImportUnrecognized", retryable: false },
  "annotations/import-too-large": { key: "annotationImportTooLarge", retryable: false },
  "annotations/invalid-cursor": { key: "annotationInvalidInput", retryable: false },
  "annotations/forbidden": { key: "annotationForbidden", retryable: false },
  "bookmarks/invalid-input": { key: "bookmarkInvalidInput", retryable: false },
  "bookmarks/not-found": { key: "bookmarkNotFound", retryable: false },
  "reminders/invalid-input": { key: "reminderInvalidInput", retryable: false },
  "reminders/not-found": { key: "reminderNotFound", retryable: false },
  "reminders/not-owner": { key: "reminderNotOwner", retryable: false },
  "reminders/in-the-past": { key: "reminderInThePast", retryable: false },
  "reminders/limit": { key: "reminderLimit", retryable: false },
  "reminders/permission-unavailable": { key: "reminderPermissionUnavailable", retryable: true },
  "reminders/schedule-failed": { key: "reminderScheduleFailed", retryable: true },
  "book/unsupported-encryption": { key: "bookEncryption", retryable: false },
  "book/unsupported-format": { key: "bookUnsupportedFormat", retryable: false },
  "book/parse-failed": { key: "bookParseFailed", retryable: false },
  [ERR_FS_NOT_FOUND]: { key: "fsNotFound", retryable: false },
  [ERR_FS_PERMISSION]: { key: "fsPermission", retryable: false },
  [ERR_FS_NO_SPACE]: { key: "fsNoSpace", retryable: false },
  [ERR_DB_LOCKED]: { key: "dbLocked", retryable: true },
  [ERR_DB_ERROR]: { key: "dbError", retryable: false },
  [ERR_EVENT_HLC_CONFLICT]: { key: "libraryWriteRaced", retryable: true },
  [ERR_STORE_IN_USE]: { key: "libraryInUse", retryable: true },
  [ERR_STORE_SCHEMA_NEWER]: { key: "librarySchemaNewer", retryable: false },
  [ERR_SECRETS_UNAVAILABLE]: { key: "secretsUnavailable", retryable: false },
  [ERR_SYNC_NETWORK]: { key: "syncNetwork", retryable: true },
  [ERR_SYNC_SERVER]: { key: "syncServer", retryable: true },
  [ERR_SYNC_RATE_LIMITED]: { key: "syncRateLimited", retryable: true },
  [ERR_SYNC_UNAUTHORIZED]: { key: "syncUnauthorized", retryable: false, action: ACCOUNT },
  [ERR_SYNC_MISDIRECTED]: { key: "syncMisdirected", retryable: false },
  [ERR_SYNC_PASSPHRASE]: { key: "syncPassphrase", retryable: false, action: ACCOUNT },
  [ERR_SYNC_QUOTA]: { key: "syncQuota", retryable: false, action: PLAN },
  // Its own words: the file-storage line speaks of library space, which is
  // not what a full reading-data ceiling ran out of.
  [ERR_SYNC_RECORD_QUOTA]: { key: "syncRecordQuota", retryable: false, action: PLAN },
  [ERR_SYNC_FILE_TOO_LARGE]: { key: "syncFileTooLarge", retryable: false, action: PLAN },
  [ERR_SYNC_REJECTED]: { key: "syncRejected", retryable: false },
  [ERR_SYNC_NO_LOCAL_BYTES]: { key: "syncNoLocalBytes", retryable: false },
  [ERR_SYNC_REQUEST_TOO_LARGE]: { key: "syncRequestTooLarge", retryable: false },
  [ERR_SYNC_TRANSPORT_UNAVAILABLE]: { key: "syncTransportUnavailable", retryable: false },
  [ERR_SYNC_TRANSPORT_MISMATCH]: { key: "syncTransportMismatch", retryable: false, action: TRANSPORT_SETTINGS },
  [ERR_SYNC_LOG_INCOMPLETE]: { key: "syncLogIncomplete", retryable: true },
  [ERR_SYNC_CHECKPOINT_MISMATCH]: { key: "syncCheckpointMismatch", retryable: false },
  [ERR_SYNC_CHECKPOINT_PRECONDITION]: { key: "syncCheckpointPrecondition", retryable: true },
  [ERR_APP_STORE_UNAVAILABLE]: { key: "appStoreUnavailable", retryable: true },
  [ERR_APP_STORE_PURCHASE_FAILED]: { key: "appStorePurchaseFailed", retryable: true },
  [ERR_APP_STORE_CLAIMED]: { key: "appStoreClaimed", retryable: false, action: ACCOUNT },
  [ERR_APP_STORE_UNCONFIRMED]: { key: "appStoreUnconfirmed", retryable: false },
  [ERR_SIGN_IN_SHEET_FAILED]: { key: "signInSheetFailed", retryable: true },
  [ERR_PLUGIN_WITHDRAWN]: { key: "pluginWithdrawn", retryable: false },
  // Asking again shows the question again.
  [ERR_AI_CONSENT_REQUIRED]: { key: "aiConsentRequired", retryable: true },
  [ERR_AI_NOT_CONFIGURED]: { key: "aiNotConfigured", retryable: false, action: AI_SETTINGS },
  [ERR_AI_MEMORY_DISABLED]: { key: "aiMemoryDisabled", retryable: false, action: AI_SETTINGS },
  [ERR_AI_CONTEXT_CHANGED]: { key: "aiContextChanged", retryable: true },
  [ERR_AI_INVALID_READING_CONTEXT]: { key: "aiInvalidReadingContext", retryable: false },
  // Legacy alias: chat rows persisted before the shared code vocabulary carry
  // the old spelling in their errorCode column. Never remove.
  "ai-not-configured": { key: "aiNotConfigured", retryable: false, action: AI_SETTINGS },
  [ERR_AI_AUTH]: { key: "aiAuth", retryable: false, action: AI_SETTINGS },
  [ERR_AI_ACCESS]: { key: "aiAccess", retryable: false, action: AI_SETTINGS },
  [ERR_AI_RATE_LIMITED]: { key: "aiRateLimited", retryable: true },
  [ERR_AI_QUOTA]: { key: "aiQuota", retryable: false },
  [ERR_AI_NETWORK]: { key: "aiNetwork", retryable: true },
  [ERR_AI_PROVIDER]: { key: "aiProvider", retryable: true },
  [ERR_AI_CONTEXT_OVERFLOW]: { key: "aiContextOverflow", retryable: false },
  [ERR_AI_UNKNOWN]: { key: "aiUnknown", retryable: false },
};

/**
 * The sync backend a failure came from. The relay syncs on its own (it
 * retries, and its session is renewed by signing in again); a plugin
 * transport such as WebDAV syncs only when asked and holds its credentials in
 * the plugin's settings, so advice that names either needs its own words.
 */
export type SyncBackend = "relay" | "transport";

const TRANSPORT_SYNC_COPY: Record<string, CopyEntry> = {
  [ERR_SYNC_NETWORK]: { key: "syncNetworkTransport", retryable: true },
  [ERR_SYNC_SERVER]: { key: "syncServerTransport", retryable: true },
  [ERR_SYNC_RATE_LIMITED]: { key: "syncRateLimitedTransport", retryable: true },
  [ERR_SYNC_UNAUTHORIZED]: { key: "syncUnauthorizedTransport", retryable: false, action: TRANSPORT_SETTINGS },
  [ERR_SYNC_CHECKPOINT_PRECONDITION]: { key: "syncCheckpointPreconditionTransport", retryable: true },
  // A transport's server address is the user's own setting; the relay's is not.
  [ERR_SYNC_MISDIRECTED]: { key: "syncMisdirectedTransport", retryable: false, action: TRANSPORT_SETTINGS },
  // The same words, another fix: a transport's server, credentials and
  // connection are its plugin's settings, and it has no ReadAware plan.
  [ERR_SYNC_PASSPHRASE]: { key: "syncPassphrase", retryable: false, action: TRANSPORT_SETTINGS },
  // A WebDAV server answers 507 (out of space) and 413 (too large) as these
  // codes: limits of the reader's own server, not of a ReadAware plan.
  [ERR_SYNC_QUOTA]: { key: "syncQuotaTransport", retryable: false },
  [ERR_SYNC_FILE_TOO_LARGE]: { key: "syncFileTooLargeTransport", retryable: false },
  // The reading-data ceiling is the relay's alone (`relay/record-quota-exceeded`,
  // mapped in relay-client); no transport reports it. The entry only keeps a
  // stray code from offering a ReadAware plan to a device that syncs without one.
  [ERR_SYNC_RECORD_QUOTA]: { key: "syncRecordQuota", retryable: false },
};

function describeEntry(entry: CopyEntry): ErrorDescription {
  return {
    body: i18n.t(`errors.${entry.key}`, { ns: "common" }),
    retryable: entry.retryable,
    action: entry.action,
  };
}

/** Copy for a bare stable code (e.g. a persisted `errorCode` column). */
export function describeErrorCode(code: string | undefined): ErrorDescription | null {
  const entry = code ? CODE_COPY[code] : undefined;
  return entry ? describeEntry(entry) : null;
}

/** Copy for a sync failure's code, worded for the backend it came from. */
export function describeSyncErrorCode(code: string | undefined, backend: SyncBackend | null): ErrorDescription | null {
  const entry = backend === "transport" && code ? TRANSPORT_SYNC_COPY[code] : undefined;
  return entry ? describeEntry(entry) : describeErrorCode(code);
}

/**
 * Copy for a thrown value. Unrecognized failures get `fallback` (already
 * localized by the caller — e.g. "Could not import this file.") or the generic
 * line; log the raw error at the failure site, don't show it.
 */
export function describeError(error: unknown, options?: { fallback?: string }): ErrorDescription {
  return describeErrorCode(errorCode(error)) ?? undescribed(error, options);
}

/** `describeError` for a sync failure, worded for the backend it came from. */
export function describeSyncError(
  error: unknown,
  backend: SyncBackend | null,
  options?: { fallback?: string },
): ErrorDescription {
  return describeSyncErrorCode(errorCode(error), backend) ?? undescribed(error, options);
}

function undescribed(error: unknown, options?: { fallback?: string }): ErrorDescription {
  return {
    body: options?.fallback ?? i18n.t("errors.generic", { ns: "common" }),
    retryable: isRetryable(error),
  };
}
