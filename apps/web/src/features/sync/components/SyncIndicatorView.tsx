/**
 * The header's sync chip, as pure presentation: an activity mark and a short
 * label of what the running cycle is doing, opening a popover with the live
 * detail and a way into the sync settings.
 *
 * Whether the chip is on screen at all is the container's call
 * (`SyncIndicator`, after `useSyncIndicatorVisible`); this renders whatever
 * it is handed, which is what makes each state reviewable without a relay.
 * The chip matches the update chip beside it (`UpdateIndicator`). On phones
 * the label folds into the button's accessible name so both chips fit the
 * header beside the navigation.
 *
 * While the popover is open the container keeps the chip mounted after the
 * cycle ends; the chip then says how it ended instead of still "syncing".
 */
import { CheckCircle, WarningCircle } from "@phosphor-icons/react";
import { Button, buttonClassName, Popover } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { usePhoneViewport } from "@read-aware/ui/media";
import { useTranslation } from "@/i18n";
import type { SyncStatusSnapshot } from "@/platform/sync/sync-scheduler";
import type { SyncBacklog } from "../hooks/useSyncStatus";
import { syncActivity, syncCycleFraction } from "../lib/sync-progress";
import { syncActivityText } from "../lib/sync-progress-text";
import { SyncActivityMark } from "./SyncActivityMark";
import { SyncProgressDetail } from "./SyncProgressDetail";

type SyncIndicatorViewProps = {
  status: SyncStatusSnapshot;
  backlog: SyncBacklog | null;
  /** Why the outbox counts could not be read, if they could not. */
  backlogError?: unknown;
  /** Title of the book currently moving, if any (see `useBlobBookTitle`). */
  movingTitle?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Opens the settings page where this backend's sync lives. */
  onOpenSettings: () => void;
};

export function SyncIndicatorView({
  status,
  backlog,
  backlogError = null,
  movingTitle = null,
  open,
  onOpenChange,
  onOpenSettings,
}: SyncIndicatorViewProps) {
  const { t } = useTranslation("settings");
  const compact = usePhoneViewport();
  const activity = syncActivity(status);
  const failed = status.state === "error" || status.state === "unauthenticated";

  const label = activity
    ? syncActivityText(t, activity)
    : failed
      ? t("dataSync.syncStatus.error")
      : t("dataSync.syncStatus.idle");

  return (
    <Popover
      open={open}
      onOpenChange={onOpenChange}
      align="left"
      className="shrink-0"
      triggerClassName={buttonClassName({
        variant: "ghost",
        size: "sm",
        className: cn("shrink-0 whitespace-nowrap text-caption text-fg-muted", compact ? "w-8 px-0" : "px-2"),
      })}
      trigger={
        <>
          {activity ? (
            <SyncActivityMark fraction={syncCycleFraction(status)} />
          ) : failed ? (
            <WarningCircle size={15} weight="regular" aria-hidden="true" />
          ) : (
            <CheckCircle size={15} weight="regular" aria-hidden="true" />
          )}
          <span className={cn(compact && "sr-only")}>{label}</span>
        </>
      }
      panelClassName="w-72"
    >
      <div className="space-y-3">
        <SyncProgressDetail status={status} backlog={backlog} backlogError={backlogError} movingTitle={movingTitle} />
        <div className="flex justify-end">
          <Button size="sm" variant="outline" onClick={onOpenSettings}>
            {t("dataSync.indicator.openSettings")}
          </Button>
        </div>
      </div>
    </Popover>
  );
}
