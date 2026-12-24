import { ArrowArcLeft, X } from "@phosphor-icons/react";
import { Button, IconButton } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";

/**
 * The way back after a jump: a small floating control over the page, naming
 * the page the reader left when the book has pages to name. Its own close
 * button keeps the reader where they are. It fades away once it has been over
 * the text long enough (useJumpReturn), and back in when it is wanted again.
 */
export function ReaderJumpReturn({
  page,
  shown = true,
  onHold,
  onBack,
  onDismiss,
}: {
  /** The page the reader left, as the header counts pages; null without one to name. */
  page: number | null;
  /** Whether it is over the page right now; faded out, it takes no press and no focus. */
  shown?: boolean;
  /** A pointer came onto it or focus into it (true), or left it again (false). */
  onHold?: (held: boolean) => void;
  onBack: () => void;
  onDismiss: () => void;
}) {
  const { t } = useTranslation("reader");
  return (
    <div
      role="group"
      aria-label={t("jumpReturn.label")}
      onPointerEnter={(event) => {
        // A finger does not rest on it; its lift would never be told apart from a mouse still there.
        if (event.pointerType === "mouse") onHold?.(true);
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") onHold?.(false);
      }}
      onFocus={() => onHold?.(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onHold?.(false);
      }}
      className={cn(
        "ra-motion-overlay-pop flex max-w-full items-center rounded-surface border border-border bg-[var(--ra-main-surface-color)] p-0.5 shadow-[0_4px_16px_-6px_rgba(28,25,23,0.25)]",
        "transition-[opacity,visibility] duration-300 ease-out motion-reduce:transition-none",
        shown ? "pointer-events-auto visible opacity-100" : "pointer-events-none invisible opacity-0",
      )}
    >
      <Button variant="ghost" size="sm" onClick={onBack} className="h-7 min-w-0 rounded-control px-2 text-caption">
        <ArrowArcLeft size={14} weight="regular" aria-hidden="true" className="shrink-0" />
        <span className="truncate tabular-nums">
          {page === null ? t("jumpReturn.back") : t("jumpReturn.toPage", { page })}
        </span>
      </Button>
      <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-border" />
      <IconButton
        size="sm"
        label={t("jumpReturn.dismiss")}
        onClick={onDismiss}
        className="rounded-control hover:bg-fg/5"
        icon={<X size={12} weight="regular" aria-hidden="true" />}
      />
    </div>
  );
}
