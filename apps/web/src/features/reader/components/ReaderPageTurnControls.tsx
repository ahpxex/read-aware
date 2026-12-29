import { CaretLeft, CaretRight } from "@phosphor-icons/react";
import { IconButton } from "@read-aware/ui";
import { useTranslation } from "@/i18n";

type ReaderPageTurnControlsProps = {
  /** Shown only in single-page mode; spreads keep the page edges clear. */
  visible: boolean;
  onPrev: () => void;
  /** Absent after the book's last page, where there is only the way back. */
  onNext?: () => void;
};

/**
 * Explicit page-turn affordances pinned to the reader's left and right edges.
 * By default tapping book content doesn't turn the page — a stray click while
 * reading shouldn't cost you your place (tap zones are an opt-in reading
 * preference) — so single-page mode offers these buttons alongside wheel,
 * swipe and keyboard navigation. Each button lives inside a
 * non-interactive edge strip, so the surrounding gutter still falls through to
 * the shell toggle underneath.
 *
 * Hidden on coarse pointers: touch turns pages by swiping, and dropping the
 * edge chrome keeps the text immersive.
 */
export function ReaderPageTurnControls({ visible, onPrev, onNext }: ReaderPageTurnControlsProps) {
  const { t } = useTranslation("reader");
  if (!visible) return null;

  const buttonClassName =
    "pointer-events-auto h-11 w-11 text-fg-subtle opacity-70 transition-opacity hover:text-fg hover:opacity-100";

  return (
    <>
      <div className="pointer-events-none absolute inset-y-0 left-[var(--ra-safe-left)] z-30 flex items-center pl-1 sm:pl-3 pointer-coarse:hidden">
        <IconButton
          size="md"
          label={t("previousPage")}
          onClick={onPrev}
          className={buttonClassName}
          icon={<CaretLeft size={24} weight="regular" aria-hidden="true" />}
        />
      </div>
      {onNext && (
        <div className="pointer-events-none absolute inset-y-0 right-[var(--ra-safe-right)] z-30 flex items-center pr-1 sm:pr-3 pointer-coarse:hidden">
          <IconButton
            size="md"
            label={t("nextPage")}
            onClick={onNext}
            className={buttonClassName}
            icon={<CaretRight size={24} weight="regular" aria-hidden="true" />}
          />
        </div>
      )}
    </>
  );
}
