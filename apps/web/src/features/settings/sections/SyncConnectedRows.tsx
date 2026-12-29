/**
 * Rows every connected sync backend shows, as pure presentation shared by the
 * Data & Sync group (`SyncGroupView`) and a plugin transport's own settings
 * page (`TransportSyncGroupView`): the Status row with its "sync now"
 * control, the per-book upload backlog, and the disconnect confirmation.
 * Account, plan and billing live on the Account page and stay out.
 *
 * The tone is informational: a paused upload, a full library or a cycle that
 * will retry says what still works and what happens next, in the muted body
 * colour. Red is kept for an action that failed, which the caller reports as
 * a toast.
 */
import type { ReactNode } from "react";
import { Button, Dialog, InlineError, SettingsRow } from "@read-aware/ui";
import { ERR_SYNC_FILE_TOO_LARGE, ERR_SYNC_QUOTA } from "@read-aware/core";
import { describeError, formatBytes, useTranslation, describeSyncErrorCode } from "@/i18n";
import type { ErrorAction, SyncBackend } from "@/i18n/describe-error";
import type { SyncStatusSnapshot } from "@/platform/sync/sync-scheduler";
import {
  movingBookText,
  pendingText,
  syncCycleFraction,
  syncMoving,
  waitingText,
  type SyncBacklog,
  type SyncBookBacklogRow,
} from "@/features/sync";
import { backlogLimits, rejectionCode } from "../lib/sync-backlog";

type SyncStatusRowProps = {
  status: SyncStatusSnapshot;
  backlog: SyncBacklog | null;
  /** Why the outbox counts could not be read, if they could not: said, never left as "nothing waiting". */
  backlogError?: unknown;
  /** Title of the book whose blob is moving right now, if any. */
  movingBookTitle: string | null;
  /** Appended after the idle line — a transport says its cadence is manual. */
  hint?: string;
  /** Replaces the sync-now control; a rejected relay session points to the Account page. */
  control?: ReactNode;
  /**
   * The fixes this page can lead to, by the action a failure names
   * (`describeSyncErrorCode`). A failure that trying again cannot pass
   * offers its fix here in place of Sync now; one whose fix is not listed
   * (it is on this page already, or nowhere) offers no button at all.
   */
  actions?: Partial<Record<ErrorAction, { label: string; onClick: () => void }>>;
  /** The group's first row drops its hairline. */
  onSyncNow: () => void;
};

/** The Status row's one-line description speaks with exactly one voice at a
 *  time. A paused session and a cycle that failed are stated in the body's
 *  own colour, raised to full contrast so they are not missed. */
export function SyncStatusRow({
  status,
  backlog,
  backlogError = null,
  movingBookTitle,
  hint,
  control,
  actions = {},
  onSyncNow,
}: SyncStatusRowProps) {
  const { t } = useTranslation("settings");
  const syncing = syncMoving(status);
  const fraction = syncCycleFraction(status);
  const pending = backlog !== null && backlog.events + backlog.blobs > 0 ? backlog : null;
  // An unrecognized failure may well pass: it keeps Sync now.
  const failure =
    status.state === "error" ? describeSyncErrorCode(status.lastErrorCode ?? undefined, status.backend) : null;
  const fix = failure && !failure.retryable ? (failure.action ? actions[failure.action] : undefined) : undefined;
  const description =
    status.state === "unauthenticated" ? (
      <span className="text-fg">{t("dataSync.syncStatus.signedOut")}</span>
    ) : status.state === "error" ? (
      <span className="text-fg">{failure?.body ?? t("dataSync.syncStatus.error")}</span>
    ) : syncing ? (
      [
        fraction === null
          ? t("dataSync.syncStatus.syncing")
          : `${t("dataSync.syncStatus.syncing")} ${Math.round(fraction * 100)}%`,
        // Which book is moving right now, with part progress for chunked files.
        movingBookText(t, status.progress, movingBookTitle),
      ]
        .filter(Boolean)
        .join(" · ")
    ) : (
      [
        status.waiting
          ? waitingText(t, status.waiting)
          : status.lastSyncAt
            ? t("dataSync.syncStatus.lastSync", {
                time: new Date(status.lastSyncAt).toLocaleTimeString(),
              })
            : t("dataSync.syncStatus.never"),
        backlogError !== null ? t("dataSync.progress.pendingUnknown") : pending && pendingText(t, pending),
        // How a sync starts is beside the point while one goes on by itself.
        status.waiting ? null : hint,
      ]
        .filter(Boolean)
        .join(" · ")
    );

  return (
    <SettingsRow
      title={t("dataSync.connected.statusTitle")}
      description={description}
      control={
        control ??
        (failure && !failure.retryable ? (
          fix && (
            <Button size="sm" variant="outline" onClick={fix.onClick}>
              {fix.label}
            </Button>
          )
        ) : (
          <Button size="sm" variant="outline" disabled={syncing} onClick={onSyncNow}>
            {syncing ? t("dataSync.syncStatus.syncing") : t("dataSync.connected.syncNow")}
          </Button>
        ))
      }
    />
  );
}

type SyncBookBacklogRowsProps = {
  bookBacklog: SyncBookBacklogRow[] | null;
  /** Why the backlog could not be read, if it could not: an error, not an empty list. */
  error?: unknown;
  /** The account's library space is full; a transport has no limit. */
  overLimit?: boolean;
  /**
   * Whose limits refused a file: the relay's are the plan's, a transport's
   * are its server's (a WebDAV server's 507 and 413).
   */
  backend?: SyncBackend;
  /**
   * What the reader can do about the limits the backlog shows (the plan
   * offer), under the list. When given it carries the full-library line
   * itself, so the row does not repeat it.
   */
  notice?: ReactNode;
};

/** Per-book upload backlog: which files the remote doesn't hold yet and why.
 *  Renders nothing when every book's file made it — the panel says nothing
 *  when there is nothing to say. */
export function SyncBookBacklogRows({
  bookBacklog,
  error = null,
  overLimit = false,
  backend = "relay",
  notice,
}: SyncBookBacklogRowsProps) {
  const { t } = useTranslation("settings");
  if (error !== null)
    return (
      <SettingsRow
        title={t("dataSync.books.title")}
        description={<InlineError compact>{describeError(error).body}</InlineError>}
      />
    );
  if (bookBacklog === null) return null;
  const { quotaBlocked } = backlogLimits(bookBacklog);
  if (!quotaBlocked && !overLimit && bookBacklog.length === 0) return null;

  const transport = backend === "transport";
  const stateLabel = (row: SyncBookBacklogRow): string => {
    if (!row.localBytes) return t("dataSync.books.awaitingOtherDevice");
    if (row.pushState === "pending") return t("dataSync.books.pending");
    if (row.pushState === "unverified") return t("dataSync.books.unverified");
    if (row.pushState === "failed") return t("dataSync.books.failed");
    const code = rejectionCode(row);
    if (code === ERR_SYNC_QUOTA)
      return t(transport ? "dataSync.books.rejectedQuotaTransport" : "dataSync.books.rejectedQuota");
    if (code === ERR_SYNC_FILE_TOO_LARGE)
      return t(transport ? "dataSync.books.rejectedTooLargeTransport" : "dataSync.books.rejectedTooLarge");
    return t("dataSync.books.rejected");
  };

  return (
    <SettingsRow
      title={t("dataSync.books.title")}
      description={
        <span className="block space-y-1.5">
          {(quotaBlocked || overLimit) && !notice && (
            <span className="block text-fg">
              {t(transport ? "dataSync.books.quotaFullTransport" : "dataSync.books.quotaFull")}
            </span>
          )}
          {bookBacklog.map((row) => (
            <span key={row.bookId} className="block">
              <span className="text-fg">{row.title}</span>
              {row.byteSize != null && ` · ${formatBytes(row.byteSize)}`}
              {" · "}
              {stateLabel(row)}
            </span>
          ))}
        </span>
      }
      detail={notice}
    />
  );
}

type SyncDisconnectDialogProps = {
  /** An account signs out on this device; a plugin transport disconnects. */
  kind?: "account" | "transport";
  open: boolean;
  /** Locks the confirmation while a connection operation is running. */
  busy: boolean;
  onClose: () => void;
  onConfirm: () => void;
};

export function SyncDisconnectDialog({
  kind = "transport",
  open,
  busy,
  onClose,
  onConfirm,
}: SyncDisconnectDialogProps) {
  const { t } = useTranslation("settings");
  const account = kind === "account";
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={account ? t("dataSync.accountPage.signOut.title") : t("dataSync.connected.disconnectTitle")}
    >
      <div className="space-y-4">
        <p>{account ? t("dataSync.accountPage.signOut.body") : t("dataSync.connected.disconnectBody")}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="ghost" size="sm" disabled={busy} onClick={onClose}>
            {t("dataSync.connected.cancel")}
          </Button>
          {/* Signing out keeps everything on this device: not a destructive act. */}
          <Button variant={account ? "solid" : "danger"} size="sm" disabled={busy} onClick={onConfirm}>
            {account ? t("dataSync.accountPage.signOut.confirm") : t("dataSync.connected.disconnect")}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
