import { Caption, SettingsRow, SwatchGroup } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { useDisplayMode } from "../hooks/useDisplayMode";
import { usePageColorOptions } from "../hooks/useReaderPalette";
import type { ReaderSettingsPreferences } from "../lib/reader-settings";

type PageColorChoiceProps = {
  prefs: ReaderSettingsPreferences;
  onChange: (next: ReaderSettingsPreferences) => void;
  /** `row` is one line of a settings list; else the colors stand under their label, for a panel. */
  layout?: "swatches" | "row";
};

/**
 * The page's color, each shown as itself. A color and nothing else: the font and
 * the sizes are the reader's own, whatever a plugin's theme would like.
 */
export function PageColorChoice({ prefs, onChange, layout = "swatches" }: PageColorChoiceProps) {
  const { t } = useTranslation("reader");
  const colors = usePageColorOptions();
  const { eink } = useDisplayMode();
  // E-ink mode paints every page black on white: the colors would change nothing.
  if (eink && layout === "row") return <SettingsRow title={t("pageColor")} description={t("pageColorEink")} />;
  if (eink) return <Caption className="block text-fg-subtle">{t("pageColorEink")}</Caption>;
  return (
    <SwatchGroup
      label={t("pageColor")}
      layout={layout}
      spread
      className={layout === "row" ? undefined : "max-w-sm"}
      value={prefs.theme}
      options={colors}
      onChange={(theme) => onChange({ ...prefs, theme })}
    />
  );
}
