import { ChoiceGroup } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { pageFitOptions, resolveFixedLayoutFit } from "../lib/fixed-layout-zoom";
import { useFixedLayoutZoomSetting } from "../hooks/useFixedLayoutZoomSetting";

type FixedLayoutFitChoiceProps = {
  bookId: string;
  /** Whether the book reads as a continuous scroll, which decides what the default fit is. */
  scrolled: boolean;
};

/** What 100% fits to — the page's width or the whole page. Choosing one returns the zoom to it. */
export function FixedLayoutFitChoice({ bookId, scrolled }: FixedLayoutFitChoiceProps) {
  const { t } = useTranslation("reader");
  const { zoom, setFit } = useFixedLayoutZoomSetting(bookId);
  return (
    <ChoiceGroup
      layout="track"
      label={t("pageFit")}
      value={resolveFixedLayoutFit(zoom.fit, scrolled)}
      options={pageFitOptions(t)}
      onChange={(fit) => setFit(fit)}
    />
  );
}
