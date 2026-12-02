import type { Ref } from "react";
import { CaretLeft } from "@phosphor-icons/react";
import { Body, IconButton } from "@read-aware/ui";
import { useTranslation } from "../../../i18n";

/**
 * The heading of a book details dialog's second page, with the way back to the
 * details. The dialog's frame has no padding (its pages scroll to its edge), so
 * the heading insets itself; the left inset is one step short so the back
 * arrow's glyph, not its hover surface, lines up with the page's content.
 */
export function BookDetailsPageHeader({
  title,
  onBack,
  backRef,
}: {
  title: string;
  onBack: () => void;
  /** Focus lands here on entry, so the way back is the first stop. */
  backRef?: Ref<HTMLButtonElement>;
}) {
  const { t } = useTranslation("shelf");
  return (
    <div className="flex shrink-0 items-center gap-1 pb-3 pl-4 pr-6 pt-6">
      <IconButton
        ref={backRef}
        label={t("details.back")}
        onClick={onBack}
        icon={<CaretLeft size={18} aria-hidden="true" />}
      />
      <Body as="h2" className="font-sans text-sm font-medium text-fg">
        {title}
      </Body>
    </div>
  );
}
