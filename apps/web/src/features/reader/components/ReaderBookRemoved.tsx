import { Trash } from "@phosphor-icons/react";
import { Button } from "@read-aware/ui";
import { useTranslation } from "@/i18n";

/**
 * The open book was removed — on another device, as a sync brought it, or by
 * the CLI on this one — and the reader goes on showing it. Floats over the
 * page like the other notices (ReaderSyncedPosition) and stays until the
 * reader keeps the book or closes it: there is nothing to dismiss, as
 * highlights, notes and bookmarks wait on the choice, which it says.
 * Keeping brings the book back on every device. When keeping failed in a
 * way pressing it again cannot fix, the failure takes the action's place.
 */
export function ReaderBookRemoved({
  removedElsewhere,
  keeping,
  failure,
  onKeep,
}: {
  removedElsewhere: boolean;
  keeping: boolean;
  failure: string | null;
  onKeep: () => void;
}) {
  const { t } = useTranslation("reader");
  const title = removedElsewhere ? t("bookRemoved.elsewhere") : t("bookRemoved.here");
  return (
    <div
      role="group"
      aria-label={title}
      className="ra-motion-overlay-pop pointer-events-auto flex max-w-[30rem] items-start gap-2.5 rounded-surface border border-border bg-[var(--ra-main-surface-color)] py-2 pr-2 pl-3 shadow-[0_4px_16px_-6px_rgba(28,25,23,0.25)]"
    >
      <Trash size={14} weight="regular" aria-hidden="true" className="mt-0.5 shrink-0 text-fg-muted" />
      <div className="min-w-0 flex-1">
        <p className="text-caption font-medium text-fg">{title}</p>
        <p className="text-caption text-fg-muted">{failure ?? t("bookRemoved.paused")}</p>
      </div>
      {!failure && (
        <Button
          variant="outline"
          size="sm"
          onClick={onKeep}
          disabled={keeping}
          aria-busy={keeping}
          className="h-7 shrink-0 self-center rounded-control px-2 text-caption"
        >
          {t("bookRemoved.keep")}
        </Button>
      )}
    </div>
  );
}
