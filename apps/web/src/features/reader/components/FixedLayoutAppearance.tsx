import { Caption, ChoiceGroup } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import {
  fixedLayoutColorOptions,
  PageColorChoice,
  readingModeOptions,
  ScrollHeaderFooterRow,
  type ReaderSettingsPreferences,
} from "@/features/settings";
import { FixedLayoutFitChoice } from "./FixedLayoutFitChoice";

type FixedLayoutAppearanceProps = {
  bookId: string;
  prefs: ReaderSettingsPreferences;
  onChange: (next: ReaderSettingsPreferences) => void;
};

/**
 * What can be set of a book of fixed pages (PDF, comic, pre-paginated EPUB).
 * The publisher already set its type and the engine has no text to flow again,
 * so the typography is left out, with a line saying why: controls that change
 * nothing would read as "this book ignores my settings".
 */
export function FixedLayoutAppearance({ bookId, prefs, onChange }: FixedLayoutAppearanceProps) {
  const { t } = useTranslation("reader");
  return (
    <div className="flex flex-col gap-6">
      <PageColorChoice prefs={prefs} onChange={onChange} />
      <div>
        <ChoiceGroup
          layout="track"
          label={t("fixedLayoutColor")}
          value={prefs.fixedLayoutColor}
          options={fixedLayoutColorOptions(t)}
          onChange={(fixedLayoutColor) => onChange({ ...prefs, fixedLayoutColor })}
        />
        <Caption className="mt-2 block text-fg-subtle">{t("fixedLayoutColorHint")}</Caption>
      </div>
      <div>
        {/* Its own axis: a layout chosen for a comic does not carry novels along, nor the other way round. */}
        <ChoiceGroup
          layout="track"
          label={t("readingMode")}
          value={prefs.fixedLayoutReadingMode}
          options={readingModeOptions(t)}
          onChange={(fixedLayoutReadingMode) => onChange({ ...prefs, fixedLayoutReadingMode })}
        />
        <ScrollHeaderFooterRow prefs={prefs} readingMode={prefs.fixedLayoutReadingMode} onChange={onChange} />
      </div>
      <div>
        {/* This book's on this device, whatever the settings above are for: a zoom answers to one window and one
            document. The zoom itself is set by pinch or the zoom keys. */}
        <FixedLayoutFitChoice bookId={bookId} scrolled={prefs.fixedLayoutReadingMode === "scroll"} />
        <Caption className="mt-2 block text-fg-subtle">{t("pageZoomHint")}</Caption>
      </div>
      <Caption className="block text-fg-subtle">{t("fixedLayoutHint")}</Caption>
    </div>
  );
}
