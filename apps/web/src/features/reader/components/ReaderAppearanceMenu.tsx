import { TextAa } from "@phosphor-icons/react";
import { Popover } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { ReaderAppearancePanel } from "./ReaderAppearancePanel";

type ReaderAppearanceMenuProps = {
  bookId: string;
  fixedLayout?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

/** The desktop reader's button for the appearance of the book, with its panel. */
export function ReaderAppearanceMenu({ bookId, fixedLayout = false, open, onOpenChange }: ReaderAppearanceMenuProps) {
  const { t } = useTranslation("reader");
  return (
    <Popover
      align="right"
      triggerLabel={t("readingAppearance")}
      triggerTooltip={t("readingAppearance")}
      className="pointer-events-auto"
      triggerClassName="h-7 w-7 items-center justify-center rounded-control text-fg-muted transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg"
      trigger={<TextAa size={18} weight="regular" aria-hidden="true" />}
      open={open}
      onOpenChange={onOpenChange}
      panelClassName="[--ra-surface-inset:1.25rem] max-h-[min(72vh,34rem)] w-[22rem] overflow-y-auto"
    >
      <ReaderAppearancePanel bookId={bookId} fixedLayout={fixedLayout} />
    </Popover>
  );
}
