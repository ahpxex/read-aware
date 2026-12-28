import { Caption, SwatchGroup } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { useDisplayMode } from "../hooks/useDisplayMode";
import { usePageColors } from "../hooks/useReaderPalette";
import type { ReaderSettingsPreferences } from "../lib/reader-settings";

type PageColorChoiceProps = {
  prefs: ReaderSettingsPreferences;
  onChange: (next: ReaderSettingsPreferences) => void;
};

/** The page's color, each shown as itself. */
export function PageColorChoice({ prefs, onChange }: PageColorChoiceProps) {
  const { t } = useTranslation("reader");
  const colors = usePageColors();
  const { eink } = useDisplayMode();
  // E-ink mode paints every page black on white: the colors would change nothing.
  if (eink) return <Caption className="block text-fg-subtle">{t("pageColorEink")}</Caption>;
  return (
    <SwatchGroup
      label={t("pageColor")}
      spread
      className="max-w-sm"
      value={prefs.theme}
      options={colors.options}
      onChange={(theme) => onChange(colors.apply(prefs, theme))}
    />
  );
}
