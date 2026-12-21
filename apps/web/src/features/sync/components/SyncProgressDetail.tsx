/**
 * The sync facts as a quiet metadata strip — icon and caption pairs that
 * wrap — for the header indicator's popover. The Data & Sync panel (or a
 * transport's plugin page) states the same facts as its Status row, and both
 * phrase them through `sync-progress-text`, so they agree word for word.
 *
 * Editorial restraint: an item renders only when it says something (an empty
 * outbox and an all-zero cycle say nothing). While a cycle runs with honest
 * denominators (push, file and backfill phases) a thin bar tracks it; the
 * pull phase stays textual because its total is unknowable.
 */
import {
  ArrowsClockwise,
  ClockCounterClockwise,
  DownloadSimple,
  UploadSimple,
  WarningCircle,
} from "@phosphor-icons/react";
import { Caption, Progress } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import type { ReactNode } from "react";
import { describeSyncErrorCode, useTranslation } from "@/i18n";
import type { SyncStatusSnapshot } from "@/platform/sync/sync-scheduler";
import type { SyncBacklog } from "../hooks/useSyncStatus";
import { syncCycleFraction } from "../lib/sync-progress";
import { movingBookText, syncPhaseText } from "../lib/sync-progress-text";
import { SyncActivityMark } from "./SyncActivityMark";

type SyncProgressDetailProps = {
  status: SyncStatusSnapshot;
  backlog: SyncBacklog | null;
  /** Why the outbox counts could not be read, if they could not: said, never left out as "nothing waiting". */
  backlogError?: unknown;
  /**
   * Title of the book whose file is moving, resolved by the caller (see
   * `useBlobBookTitle`). Null when nothing is moving or the id is unknown —
   * an unresolved title drops the line rather than showing a raw blob key.
   */
  movingTitle?: string | null;
};

function Item({ icon, tone, children }: { icon: ReactNode; tone?: "error"; children: ReactNode }) {
  // Caption pins its own text-fg-muted, so the tone must be repeated on it —
  // coloring only the wrapper leaves a red icon beside gray text.
  const toneClass = tone === "error" ? "text-danger" : undefined;
  return (
    <span className={cn("inline-flex items-center gap-1.5", toneClass ?? "text-fg-muted")}>
      {icon}
      <Caption as="span" className={toneClass}>
        {children}
      </Caption>
    </span>
  );
}

const ICON = { size: 14, weight: "regular", "aria-hidden": true } as const;

export function SyncProgressDetail({
  status,
  backlog,
  backlogError = null,
  movingTitle = null,
}: SyncProgressDetailProps) {
  const { t } = useTranslation("settings");
  const { progress } = status;
  const syncing = status.state === "syncing";
  const fraction = syncCycleFraction(status);
  const movingBook = syncing ? movingBookText(t, progress, movingTitle) : null;

  const hasBacklog = backlog !== null && backlog.events + backlog.blobs > 0;
  const lastCycle = status.lastCycle;
  const hasLastCycle = !syncing && lastCycle !== null && lastCycle.pulled + lastCycle.pushed + lastCycle.blobs > 0;

  return (
    <span className="block space-y-2">
      <span className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
        {syncing ? (
          <Item icon={<SyncActivityMark fraction={fraction} />}>
            {progress ? syncPhaseText(t, progress) : t("dataSync.syncStatus.syncing")}
          </Item>
        ) : status.state === "unauthenticated" ? (
          <Item tone="error" icon={<WarningCircle {...ICON} />}>
            {t("dataSync.syncStatus.signedOut")}
          </Item>
        ) : status.state === "error" ? (
          <Item tone="error" icon={<WarningCircle {...ICON} />}>
            {describeSyncErrorCode(status.lastErrorCode ?? undefined, status.backend)?.body ??
              t("dataSync.syncStatus.error")}
          </Item>
        ) : (
          <Item icon={<ClockCounterClockwise {...ICON} />}>
            {status.lastSyncAt
              ? t("dataSync.syncStatus.lastSync", { time: new Date(status.lastSyncAt).toLocaleTimeString() })
              : t("dataSync.syncStatus.never")}
          </Item>
        )}
        {movingBook && (
          <Item icon={progress?.blobDirection === "down" ? <DownloadSimple {...ICON} /> : <UploadSimple {...ICON} />}>
            {movingBook}
          </Item>
        )}
        {backlogError !== null ? (
          <Item icon={<WarningCircle {...ICON} />}>{t("dataSync.progress.pendingUnknown")}</Item>
        ) : (
          hasBacklog && (
            <Item icon={<UploadSimple {...ICON} />}>
              {t("dataSync.progress.pending", { events: backlog.events, blobs: backlog.blobs })}
            </Item>
          )
        )}
        {!syncing && status.backfillRemaining > 0 && (
          <Item icon={<ArrowsClockwise {...ICON} />}>
            {t("dataSync.progress.backfillRemaining", { count: status.backfillRemaining })}
          </Item>
        )}
        {hasLastCycle && (
          <Item icon={<ArrowsClockwise {...ICON} />}>
            {t("dataSync.progress.lastCycle", {
              pulled: lastCycle.pulled,
              pushed: lastCycle.pushed,
              blobs: lastCycle.blobs,
            })}
          </Item>
        )}
      </span>
      {syncing && fraction !== null && <Progress size="sm" value={fraction * 100} className="max-w-56" />}
    </span>
  );
}
