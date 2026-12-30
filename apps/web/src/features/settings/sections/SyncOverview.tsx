/**
 * Where sync stands, for a connected device: one sentence with what it means
 * and the one thing to press, the books on their way up by their covers, the
 * books that wait for something else by name, and what the reader has on the
 * account's other devices meanwhile. Shared by Data & Sync (`SyncGroupView`)
 * and a plugin transport's own page (`TransportSyncGroupView`), which has no
 * account and so no devices and no plan.
 *
 * The tone is informational: a paused upload, a full library or a cycle that
 * will retry says what still works and what happens next. An action that
 * failed is the caller's toast.
 */
import { useAtomValue } from "jotai";
import type { ReactNode } from "react";
import type { AccountDevice } from "@read-aware/core";
import { Button, InlineError } from "@read-aware/ui";
import { libraryBooksAtom } from "@/features/library";
import { bookIdFromBlobKey, syncMoving, type SyncBacklog, type SyncBookBacklogRow } from "@/features/sync";
import { describeError, useTranslation } from "@/i18n";
import type { ErrorAction } from "@/i18n/describe-error";
import type { SyncStatusSnapshot } from "@/platform/sync/sync-scheduler";
import { SettingsOpening } from "../components/SettingsOpening";
import { useSteadySyncStatus } from "../hooks/useSteadySyncStatus";
import { useUploadShelf } from "../hooks/useUploadShelf";
import { sortBacklog, syncControl, syncMoment } from "../lib/sync-overview";
import { syncControlText, syncSentence } from "../lib/sync-overview-text";
import { deviceStanding } from "../lib/sync-devices";
import { SyncBookCovers, type MovingBook } from "./SyncBookCovers";
import { SyncBookList } from "./SyncBookList";
import { SyncDevices } from "./SyncDevices";

type SyncOverviewProps = {
  status: SyncStatusSnapshot;
  backlog: SyncBacklog | null;
  /** Why the outbox counts could not be read, if they could not. */
  backlogError?: unknown;
  bookBacklog: SyncBookBacklogRow[] | null;
  /** Why the per-book backlog could not be read, if it could not. */
  bookBacklogError?: unknown;
  /** Title of the book whose file is moving right now, if any. */
  movingBookTitle: string | null;
  /** The account's library space is used up; a transport has no such number. */
  overLimit?: boolean;
  /** The plan that lifts the limit the books wait for, under them. */
  offer?: ReactNode;
  /** The account's other devices; null where there is no account or no list yet. */
  devices?: readonly AccountDevice[] | null;
  /**
   * The fixes this page can lead to, by the action a moment names. One not
   * listed (it is on this page already, or nowhere) shows no button.
   */
  actions?: Partial<Record<ErrorAction, () => void>>;
  onSyncNow: () => void;
  /** On a plate of a page with a title of its own (`SettingsOpening`). */
  inset?: boolean;
  /** The clock everything is measured against (fixed in stories). */
  now?: number;
};

/** The file going up now. A file coming down is another book's business. */
function movingUp({ progress }: SyncStatusSnapshot): MovingBook | null {
  if (progress?.blobDirection !== "up" || !progress.blobKey?.startsWith("bookfile:")) return null;
  const bookId = bookIdFromBlobKey(progress.blobKey);
  if (bookId === null) return null;
  return {
    bookId,
    fraction: progress.blobPartsTotal > 0 ? Math.min(1, progress.blobPartsDone / progress.blobPartsTotal) : null,
  };
}

export function SyncOverview({
  status,
  backlog,
  backlogError = null,
  bookBacklog,
  bookBacklogError = null,
  movingBookTitle,
  overLimit = false,
  offer = null,
  devices = null,
  actions = {},
  onSyncNow,
  inset = false,
  now = Date.now(),
}: SyncOverviewProps) {
  const { t } = useTranslation("settings");
  const books = useAtomValue(libraryBooksAtom).length;
  const told = useSteadySyncStatus(status);
  const shelf = useUploadShelf(bookBacklog);

  const transport = status.backend === "transport";
  const moment = syncMoment({ status: told, backlog, backlogError, bookBacklog, bookBacklogError, overLimit });
  const sentence =
    moment && syncSentence(t, moment, { status: told, movingBookTitle, books, elsewhere: !!devices?.length, now });
  const { queue, stuck } = sortBacklog(bookBacklog);

  const control = syncControl(moment, { backend: status.backend, moving: syncMoving(status), offered: offer !== null });
  const label = control && syncControlText(t, control);
  const press = control === "sync-now" ? onSyncNow : control && control !== "busy" && actions[control];
  const unread = bookBacklogError ?? backlogError;

  return (
    <SettingsOpening
      inset={inset}
      // There the plate is named for sync already.
      label={inset ? undefined : t("dataSync.sync")}
      says={sentence?.says}
      means={sentence?.means}
      control={
        label &&
        (press || control === "busy") && (
          <Button size="xs" variant="outline" disabled={control === "busy"} onClick={press || undefined}>
            {label}
          </Button>
        )
      }
    >
      {unread !== null && (
        <InlineError compact className="mt-2">
          {describeError(unread).body}
        </InlineError>
      )}
      {(queue.length > 0 || shelf.sent.length > 0) && (
        <SyncBookCovers shelf={shelf} moving={movingUp(status)} transport={transport} />
      )}
      {stuck.length > 0 && (
        <SyncBookList rows={stuck} transport={transport} label={t("dataSync.overview.stuckBooks")} className="mt-5" />
      )}
      {offer && <div className="mt-6">{offer}</div>}
      {/* Before the first sync there is nothing to say about them. */}
      {devices && moment && moment.kind !== "never" && (
        <SyncDevices
          devices={devices}
          now={now}
          standingOf={(device) =>
            deviceStanding(device, {
              moment,
              unsentChanges: backlog?.events ?? 0,
              // A file only another device has may well be on this very one.
              booksMissing: queue.length + stuck.filter((row) => row.localBytes).length,
              lastSyncAt: status.lastSyncAt,
              now,
            })
          }
        />
      )}
    </SettingsOpening>
  );
}
