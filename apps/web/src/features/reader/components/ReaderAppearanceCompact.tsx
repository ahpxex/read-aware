import { useState, type ReactNode } from "react";
import { CaretLeft } from "@phosphor-icons/react";
import { useAtomValue } from "jotai";
import { Caption, ChoiceGroup, IconButton, ItemList, Stepper, SwatchGroup, Toggle } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import {
  fixedLayoutColorOptions,
  fontSizeOptions,
  pageColorOptions,
  readingModeOptions,
} from "@/features/settings/lib/reader-setting-options";
import { applyReaderThemeSelection, readerThemeSwatch } from "@/features/settings/lib/reader-theme";
import {
  currentPageContext,
  customTypographyFromPresets,
  READER_CUSTOM_TYPOGRAPHY_LIMITS,
  readingModeForBook,
} from "@/features/settings/lib/reader-settings";
import { readerFontLabel } from "@/features/settings/lib/reader-font-label";
import { usePluginReaderThemeOptions } from "@/features/settings/hooks/usePluginReaderThemeOptions";
import { useDisplayMode } from "@/features/settings";
import { pluginFontsAtom, pluginThemesAtom } from "@/features/plugins/state/plugin-store";
import { ReaderTypographyControls, userFontsAtom, useScrollHeaderFooterOffered } from "@/features/settings";
import { FontList } from "@/features/settings/components/FontList";
import { useReaderAppearance } from "../hooks/useReaderAppearance";
import { FixedLayoutFitChoice } from "./FixedLayoutZoomControls";

type ReaderAppearanceCompactProps = {
  bookId: string;
  /** Fixed-layout books keep only the controls that still do visible work (see ReaderAppearanceFields). */
  fixedLayout?: boolean;
};

type Page = "main" | "font" | "layout";

/**
 * The phone's appearance controls, in the bottom bar's drawer. Same settings
 * and option lists as ReaderAppearanceFields (the desktop popover and the
 * Settings page), arranged for a thumb and a short sheet:
 *
 * - text size and page color, what people change mid-chapter, lead as a
 *   stepper and a row of swatches;
 * - below them, one line per remaining setting, as in a phone's own settings:
 *   reading mode inline, the font and the finer typography as pages that
 *   open in place (with a way back), and applying to this book as a switch.
 *
 * Every line keeps one height and one type size, so the sheet reads as a
 * list rather than a stack of differently shaped forms.
 */
export function ReaderAppearanceCompact({ bookId, fixedLayout = false }: ReaderAppearanceCompactProps) {
  const { t } = useTranslation(["reader", "settings"]);
  const { language, scope, prefs, setScope, updatePrefs } = useReaderAppearance(bookId);
  const pluginThemes = useAtomValue(pluginThemesAtom);
  const pluginFonts = useAtomValue(pluginFontsAtom);
  const userFonts = useAtomValue(userFontsAtom);
  const pluginThemeOptions = usePluginReaderThemeOptions();
  const { eink } = useDisplayMode();
  const [page, setPage] = useState<Page>("main");
  const readingMode = readingModeForBook(prefs, fixedLayout);
  const scrollHeaderFooterOffered = useScrollHeaderFooterOffered(readingMode);

  if (page === "font") {
    return (
      <Subpage title={t("settings:font.label")} backLabel={t("readingAppearance")} onBack={() => setPage("main")}>
        <FontList
          value={prefs.fontFamily}
          fontWeight={prefs.fontWeight}
          onChange={(fontFamily) => updatePrefs({ ...prefs, fontFamily })}
        />
      </Subpage>
    );
  }
  if (page === "layout") {
    return (
      <Subpage title={t("appearanceMoreLayout")} backLabel={t("readingAppearance")} onBack={() => setPage("main")}>
        <div className="flex flex-col gap-5">
          <ReaderTypographyControls prefs={prefs} onChange={updatePrefs} showFontSize={false} language={language} />
        </div>
      </Subpage>
    );
  }

  const sizes = fontSizeOptions(t);
  const sizeIndex = Math.max(
    0,
    sizes.findIndex((option) => option.value === prefs.fontSize),
  );
  // Custom mode steps exact px instead of the preset ladder — same gesture,
  // the numbers behind it.
  const customSize = prefs.typographyMode === "custom";
  const customValues = prefs.customTypography ?? customTypographyFromPresets(prefs, currentPageContext(language));
  const pxLimits = READER_CUSTOM_TYPOGRAPHY_LIMITS.fontSizePx;
  const stepSize = (by: number) => {
    if (customSize) {
      const fontSizePx = Math.min(pxLimits.max, Math.max(pxLimits.min, customValues.fontSizePx + by));
      updatePrefs({ ...prefs, customTypography: { ...customValues, fontSizePx } });
      return;
    }
    const next = sizes[sizeIndex + by];
    if (next) updatePrefs({ ...prefs, fontSize: next.value });
  };
  const swatches = [...pageColorOptions(t), ...pluginThemeOptions].map((option) => ({
    ...option,
    ...readerThemeSwatch(option.value, pluginThemes),
  }));

  return (
    <div className="flex flex-col">
      <div className="flex flex-col gap-4 px-4 pb-4">
        {!fixedLayout && (
          <Stepper
            // Its letters end where the swatches under them do, not its wider buttons.
            className="-mr-4 -ml-4.5"
            label={t("fontSize")}
            valueText={
              customSize ? t("fontSizeValue", { value: customValues.fontSizePx }) : (sizes[sizeIndex]?.label ?? "")
            }
            canDecrement={customSize ? customValues.fontSizePx > pxLimits.min : sizeIndex > 0}
            canIncrement={customSize ? customValues.fontSizePx < pxLimits.max : sizeIndex < sizes.length - 1}
            onDecrement={() => stepSize(-1)}
            onIncrement={() => stepSize(1)}
            decrementLabel={t("fontSizeSmaller")}
            incrementLabel={t("fontSizeLarger")}
            decrementIcon={
              <span aria-hidden="true" className="font-serif text-[15px] leading-none">
                A
              </span>
            }
            incrementIcon={
              <span aria-hidden="true" className="font-serif text-[22px] leading-none">
                A
              </span>
            }
          />
        )}
        {/* E-ink mode paints every page black on white; a page-color row
            would only offer choices that change nothing. */}
        {eink ? (
          <Caption className="block text-fg-subtle">{t("pageColorEink")}</Caption>
        ) : (
          <SwatchGroup
            ariaLabel={t("pageColor")}
            showLabels={false}
            spread
            value={prefs.theme}
            options={swatches}
            onChange={(theme) => updatePrefs(applyReaderThemeSelection(prefs, theme, pluginThemes))}
          />
        )}
      </div>

      <ItemList className="border-t border-border/60 px-4">
        <ItemList.Item
          title={t("readingMode")}
          disclosure="none"
          wrapAccessories
          accessories={
            // Fixed-layout books read on their own mode axis (see ReaderAppearanceFields).
            <ChoiceGroup
              ariaLabel={t("readingMode")}
              value={readingMode}
              options={readingModeOptions(t)}
              onChange={(mode) =>
                updatePrefs(fixedLayout ? { ...prefs, fixedLayoutReadingMode: mode } : { ...prefs, readingMode: mode })
              }
              className="pt-1.5 [&>div]:gap-x-4"
            />
          }
        />
        {scrollHeaderFooterOffered && (
          <ItemList.Item
            title={t("scrollHeaderFooter")}
            subtitle={t("scrollHeaderFooterHint")}
            disclosure="none"
            accessories={
              <Toggle
                aria-label={t("scrollHeaderFooter")}
                checked={prefs.scrollHeaderFooter}
                onChange={(scrollHeaderFooter) => updatePrefs({ ...prefs, scrollHeaderFooter })}
              />
            }
          />
        )}
        {fixedLayout ? (
          <>
            <ItemList.Item
              title={t("pageFit")}
              subtitle={t("pageZoomHint")}
              disclosure="none"
              accessories={
                <FixedLayoutFitChoice
                  bookId={bookId}
                  scrolled={prefs.fixedLayoutReadingMode === "scroll"}
                  inline
                  className="pt-1.5 [&>div]:gap-x-4"
                />
              }
            />
            <ItemList.Item
              title={t("fixedLayoutColor")}
              disclosure="none"
              wrapAccessories
              accessories={
                <ChoiceGroup
                  ariaLabel={t("fixedLayoutColor")}
                  value={prefs.fixedLayoutColor}
                  options={fixedLayoutColorOptions(t)}
                  onChange={(fixedLayoutColor) => updatePrefs({ ...prefs, fixedLayoutColor })}
                  className="pt-1.5 [&>div]:gap-x-4"
                />
              }
            />
          </>
        ) : (
          <>
            <ItemList.Item
              title={t("settings:font.label")}
              accessories={
                <span className="max-w-[10rem] truncate font-sans text-sm text-fg-subtle">
                  {readerFontLabel(prefs.fontFamily, pluginFonts, userFonts)}
                </span>
              }
              onClick={() => setPage("font")}
            />
            <ItemList.Item title={t("appearanceMoreLayout")} onClick={() => setPage("layout")} />
          </>
        )}
        <ItemList.Item
          title={t("scopeBookOnly")}
          subtitle={scope === "book" ? t("scopeHintBook") : undefined}
          disclosure="none"
          accessories={
            <Toggle
              aria-label={t("scopeBookOnly")}
              checked={scope === "book"}
              onChange={(bookOnly) => setScope(bookOnly ? "book" : "global")}
            />
          }
        />
      </ItemList>
      {fixedLayout && <Caption className="block px-4 pt-2 text-fg-subtle">{t("fixedLayoutHint")}</Caption>}
    </div>
  );
}

/** A page opened from a line of the main list, with its way back. */
function Subpage({
  title,
  backLabel,
  onBack,
  children,
}: {
  title: string;
  backLabel: string;
  onBack: () => void;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col">
      <div className="flex items-center gap-1 px-2 pb-2">
        <IconButton label={backLabel} onClick={onBack} icon={<CaretLeft size={18} aria-hidden="true" />} />
        <span className="font-sans text-sm font-medium text-fg">{title}</span>
      </div>
      <div className="px-4 pb-4">{children}</div>
    </div>
  );
}
