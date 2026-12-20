import { Devices, X } from "@phosphor-icons/react";
import { Button, IconButton } from "@read-aware/ui";
import { useTranslation } from "../../../i18n";
import type { SyncedPlace } from "../lib/synced-position";

/**
 * Another device's newer place in the book, offered over the page: a small
 * floating control like the way back after a jump (ReaderJumpReturn), naming
 * the chapter or page when there is one to name. Going there is the reader's
 * choice; its own close button keeps the reader where they are.
 */
export function ReaderSyncedPosition({
  place,
  onGo,
  onDismiss,
}: {
  place: SyncedPlace | null;
  onGo: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation("reader");
  const message =
    place === null
      ? t("syncedPosition.elsewhere")
      : place.kind === "chapter"
        ? t("syncedPosition.atChapter", { chapter: place.title })
        : t("syncedPosition.atPage", { page: place.page });
  return (
    <div
      role="group"
      aria-label={t("syncedPosition.label")}
      className="ra-motion-overlay-pop pointer-events-auto flex max-w-full items-center gap-1 rounded-surface border border-border bg-[var(--ra-main-surface-color)] p-0.5 pl-2 shadow-[0_4px_16px_-6px_rgba(28,25,23,0.25)]"
    >
      <Devices size={14} weight="regular" aria-hidden="true" className="shrink-0 text-fg-muted" />
      <p className="min-w-0 truncate text-caption text-fg-muted" title={message}>
        {message}
      </p>
      <Button variant="ghost" size="sm" onClick={onGo} className="h-7 shrink-0 rounded-control px-2 text-caption">
        {t("syncedPosition.go")}
      </Button>
      <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-border" />
      <IconButton
        size="sm"
        label={t("syncedPosition.dismiss")}
        onClick={onDismiss}
        className="rounded-control hover:bg-fg/5"
        icon={<X size={12} weight="regular" aria-hidden="true" />}
      />
    </div>
  );
}
