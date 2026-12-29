/**
 * The sync page in words: the sentence that says where sync stands, the line
 * under it, a book's own line, and what another device has by now. What to say
 * is decided in `sync-overview.ts` and `sync-devices.ts`; this only phrases it.
 */
import type { TFunction } from "i18next";
import { ERR_SYNC_FILE_TOO_LARGE, ERR_SYNC_QUOTA, ERR_SYNC_RECORD_QUOTA } from "@read-aware/core";
import { formatBytes, formatDate, formatPercent, formatTime } from "@/i18n";
import { movingBookText, pendingText, syncPhaseText, waitingText, type SyncBookBacklogRow } from "@/features/sync";
import type { SyncStatusSnapshot } from "@/platform/sync/sync-scheduler";
import { rejectionCode } from "./sync-backlog";
import type { DeviceStanding } from "./sync-devices";
import type { SyncControl, SyncMoment } from "./sync-overview";

type T = TFunction<"settings">;

/** From this many books on, an upload takes long enough to say that it needs no watching. */
const LONG_QUEUE = 50;

/** The clock today, the date with it on any other day. */
function momentOf(value: number, now: number): string {
  if (new Date(value).toDateString() === new Date(now).toDateString()) return formatTime(value);
  return formatDate(value, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export type SyncSentence = {
  says: string;
  /** What it means for the reader; null when the sentence has said it all. */
  means: string | null;
};

type Told = {
  status: SyncStatusSnapshot;
  /** Title of the book whose file is moving right now, if any. */
  movingBookTitle: string | null;
  /** Books on the shelf. */
  books: number;
  /** The account has other devices. */
  elsewhere: boolean;
  now: number;
};

export function syncSentence(t: T, moment: SyncMoment, told: Told): SyncSentence {
  const { status } = told;
  const transport = status.backend === "transport";
  const manual = transport ? t("dataSync.overview.manual") : null;
  const sentences = (...parts: Array<string | null>) =>
    parts
      .filter((part) => part !== null)
      .reduce<string | null>(
        (before, after) => (before === null ? after : t("dataSync.overview.sentences", { before, after })),
        null,
      );
  const lastSync = () =>
    status.lastSyncAt === null
      ? null
      : t("dataSync.overview.lastSync", { time: momentOf(status.lastSyncAt, told.now) });

  switch (moment.kind) {
    case "paused":
      return { says: t("dataSync.overview.paused"), means: t("dataSync.overview.pausedMeans") };
    case "stopped":
      if (moment.code === ERR_SYNC_RECORD_QUOTA)
        return { says: t("dataSync.limitNotice.recordsTitle"), means: t("dataSync.limitNotice.recordsBody") };
      return { says: t("dataSync.overview.stopped"), means: moment.reason };
    case "partial":
      return { says: t("dataSync.overview.partial"), means: moment.reason };
    case "full":
      if (moment.blocked === 0)
        return transport
          ? { says: t("dataSync.overview.serverFull"), means: t("dataSync.overview.fullMeans") }
          : { says: t("dataSync.limitNotice.quotaTitle"), means: t("dataSync.limitNotice.quotaBody") };
      return {
        says: t(transport ? "dataSync.overview.serverFullBooks" : "dataSync.overview.fullBooks", {
          count: moment.blocked,
        }),
        means: t("dataSync.overview.fullMeans"),
      };
    case "failing":
      return {
        says:
          moment.left > 0
            ? t("dataSync.overview.notUploaded", { count: moment.left })
            : t("dataSync.overview.cannotSync"),
        means: sentences(
          moment.resumes ? t("dataSync.overview.resumes", { reason: waitingText(t, moment.resumes) }) : moment.reason,
          t("dataSync.overview.readingWorks"),
        ),
      };
    case "connecting":
      return { says: t("dataSync.overview.connecting"), means: t("dataSync.overview.readingWorks") };
    case "uploading":
      return {
        says: t("dataSync.overview.uploading", { count: moment.left }),
        means: sentences(
          moment.bytes === null ? null : t("dataSync.overview.bytesLeft", { size: formatBytes(moment.bytes) }),
          moment.left >= LONG_QUEUE ? t("dataSync.overview.keepsGoing") : null,
        ),
      };
    case "syncing":
      return {
        says: t("dataSync.syncStatus.syncing"),
        means: status.progress
          ? (movingBookText(t, status.progress, told.movingBookTitle) ?? syncPhaseText(t, status.progress))
          : null,
      };
    case "queued":
      return {
        says: t("dataSync.overview.notUploaded", { count: moment.left }),
        means: manual ?? t("dataSync.overview.triesAgain"),
      };
    case "uncounted":
      return { says: t("dataSync.progress.pendingUnknown"), means: manual };
    case "never":
      return { says: t("dataSync.syncStatus.never"), means: manual };
    case "unsent":
      return {
        says: t("dataSync.overview.unsent"),
        means: [pendingText(t, moment.waiting), transport ? t("dataSync.transport.manualHint") : null]
          .filter(Boolean)
          .join(" · "),
      };
    case "settled": {
      if (moment.except > 0)
        return {
          says: t("dataSync.overview.allBut", { count: moment.except }),
          means: sentences(lastSync(), manual),
        };
      const all =
        told.books > 0 ? t("dataSync.overview.allBooks", { count: told.books }) : t("dataSync.overview.everything");
      if (!told.elsewhere) return { says: all, means: sentences(lastSync(), manual) };
      return {
        says: t("dataSync.overview.anyDevice"),
        means: sentences(
          told.books > 0 ? t("dataSync.overview.allBooksSentence", { count: told.books }) : null,
          lastSync(),
        ),
      };
    }
  }
}

export function syncControlText(t: T, control: NonNullable<SyncControl>): string | null {
  switch (control) {
    case "sync-now":
      return t("dataSync.connected.syncNow");
    case "try-now":
      return t("dataSync.overview.tryNow");
    case "busy":
      return t("dataSync.syncStatus.syncing");
    case "open-account":
      return t("dataSync.openAccount");
    case "see-plan":
      return t("dataSync.limitNotice.seePlan");
    default:
      // A fix that is on this page already, or on none.
      return null;
  }
}

/** How a book's file stands, beside its title. */
export function bookLineText(
  t: T,
  row: SyncBookBacklogRow,
  { transport, moving }: { transport: boolean; moving: { fraction: number | null } | null },
): string {
  const size = row.byteSize === null ? null : formatBytes(row.byteSize);
  return [size, bookStateText(t, row, transport, moving)].filter(Boolean).join(" · ");
}

function bookStateText(
  t: T,
  row: SyncBookBacklogRow,
  transport: boolean,
  moving: { fraction: number | null } | null,
): string {
  if (moving)
    return moving.fraction === null
      ? t("dataSync.overview.bookUploading")
      : t("dataSync.overview.bookUploadingShare", { share: formatPercent(moving.fraction * 100) });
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
}

/** What another device has by now, for the reader who picks it up. */
export function deviceStandingText(t: T, standing: DeviceStanding, now: number): string {
  switch (standing.kind) {
    case "away":
      return t("dataSync.overview.devices.away", { count: standing.days });
    case "behind":
      return standing.since === null
        ? t("dataSync.overview.devices.behind")
        : t("dataSync.overview.devices.behindSince", { time: momentOf(standing.since, now) });
    case "missing":
      return t("dataSync.overview.devices.missing", { count: standing.books });
    case "ready":
      return t("dataSync.overview.devices.ready");
  }
}
