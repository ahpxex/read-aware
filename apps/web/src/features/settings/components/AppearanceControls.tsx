import type { ReactNode } from "react";
import { CaretRight } from "@phosphor-icons/react";
import { Button, ChoiceGroup, Plate, SettingsRow, Slider, SpecimenGroup } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import {
  currentPageContext,
  customTypographyFromPresets,
  READER_CUSTOM_TYPOGRAPHY_LIMITS,
  READER_FONT_SIZE_REM,
  READER_FONT_WEIGHTS,
  resolveReaderFontWeight,
  type ReaderCustomTypography,
  type ReaderSettingsPreferences,
} from "../lib/reader-settings";
import { resolveReaderFontStack, SPREAD_MAX_OUTER_FRACTION } from "../lib/reader-css";
import {
  fontSizeOptions,
  fontWeightOptions,
  lineSpacingOptions,
  paragraphSpacingOptions,
  readingModeOptions,
  textAlignOptions,
  textIndentOptions,
  textWidthOptions,
} from "../lib/reader-setting-options";
import { useCuratedFontFace } from "../hooks/useCuratedFontFace";
import { useReaderFontLabel, useRegisteredPluginFont } from "../hooks/usePluginFonts";
import { PageColorChoice } from "./PageColorChoice";

export type AppearanceControlsProps = {
  prefs: ReaderSettingsPreferences;
  onChange: (next: ReaderSettingsPreferences) => void;
  /** The open book's language, where there is one: exact values start from what its text is set in. */
  language?: string;
  /** `row` sets each as one line of a settings list, on a plate; `track` under its label, for a panel. */
  layout?: "track" | "row";
  className?: string;
};

/** A tab's controls: rows on one plate, or a stack with room around each. */
function Controls({
  layout,
  className,
  children,
}: Pick<AppearanceControlsProps, "layout" | "className"> & { children: ReactNode }) {
  return layout === "row" ? (
    <Plate className={className}>{children}</Plate>
  ) : (
    <div className={cn("flex flex-col gap-6", className)}>{children}</div>
  );
}

/** The tiers that have an exact value behind them. */
type Tier = "fontSize" | "lineSpacing" | "paragraphSpacing" | "textIndent" | "pageMargins";
const EXACT = {
  fontSize: "fontSizePx",
  lineSpacing: "lineHeight",
  paragraphSpacing: "paragraphSpacingEm",
  textIndent: "textIndentEm",
  pageMargins: "pageMarginPercent",
} as const satisfies Record<Tier, keyof ReaderCustomTypography>;

/**
 * The tiers and the exact values behind them, without a mode to know about:
 * once a value has been set by hand, the tier it equals is the chosen one, or
 * none is, and choosing a tier sets that tier's value.
 */
function useTiers({ prefs, onChange, language }: AppearanceControlsProps) {
  const page = currentPageContext(language);
  const exact = prefs.typographyMode === "custom";
  const values = (exact && prefs.customTypography) || customTypographyFromPresets(prefs, page);
  const valueOf = <K extends Tier>(tier: K, value: ReaderSettingsPreferences[K]) =>
    customTypographyFromPresets({ ...prefs, [tier]: value }, page)[EXACT[tier]];
  const set = (patch: Partial<ReaderCustomTypography>) =>
    onChange({ ...prefs, typographyMode: "custom", customTypography: { ...values, ...patch } });
  return {
    exact,
    values,
    set,
    /** The chosen one of `options`, or "" where a hand-set value lies between them. On a small page two tiers can
     * come to one value; the one last picked is then the chosen one. */
    chosen: <K extends Tier>(tier: K, options: readonly { value: ReaderSettingsPreferences[K] }[]) =>
      (exact
        ? ([prefs[tier], ...options.map((option) => option.value)].find(
            (value) => valueOf(tier, value) === values[EXACT[tier]],
          ) ?? "")
        : prefs[tier]) as ReaderSettingsPreferences[K],
    choose: <K extends Tier>(tier: K, value: ReaderSettingsPreferences[K]) =>
      onChange({
        ...prefs,
        [tier]: value,
        ...(exact && { customTypography: { ...values, [EXACT[tier]]: valueOf(tier, value) } }),
      }),
  };
}

/** The face and its size, shown in the face itself, and its weight. */
export function TextControls(
  props: AppearanceControlsProps & {
    onPickFont: () => void;
    /** Chooses the font in place of the row that opens the list. */
    fontField?: ReactNode;
  },
) {
  const { prefs, onChange, onPickFont, fontField, layout = "track", className } = props;
  const { t } = useTranslation("reader");
  const tiers = useTiers(props);
  const pluginFont = useRegisteredPluginFont(prefs.fontFamily);
  const fontLabel = useReaderFontLabel(prefs.fontFamily);
  useCuratedFontFace(prefs.fontFamily, prefs.fontWeight);
  const fontFamily = resolveReaderFontStack(prefs.fontFamily, pluginFont);
  const weight = resolveReaderFontWeight(prefs.fontWeight, prefs.fontFamily);
  const fontWeight = READER_FONT_WEIGHTS[weight];
  const character = t("specimenCharacter");
  const sizes = fontSizeOptions(t);
  const weights = fontWeightOptions(t, prefs.fontFamily);

  return (
    <Controls layout={layout} className={className}>
      {fontField ?? (
        // oxlint-disable-next-line react/forbid-elements -- a row that is its own specimen: no Button variant holds a face at this size
        <button
          type="button"
          onClick={onPickFont}
          className="group/face mt-1 flex items-center gap-4 text-left focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg"
        >
          {/* A letterform to look at, not text to read: the one size outside the scale. */}
          <span aria-hidden="true" className="text-[52px] leading-none text-fg" style={{ fontFamily, fontWeight }}>
            {t("specimenFace")}
          </span>
          <span className="min-w-0 flex-1 font-sans">
            <span className="block truncate text-sm font-medium text-fg">{fontLabel}</span>
            <span className="mt-0.5 block text-label text-fg-subtle">{t("changeFont")}</span>
          </span>
          <CaretRight
            size={16}
            aria-hidden="true"
            className="text-fg-subtle transition-colors group-hover/face:text-fg"
          />
        </button>
      )}
      <SpecimenGroup
        layout={layout === "row" ? "row" : "stacked"}
        label={t("fontSize")}
        spread
        value={tiers.chosen("fontSize", sizes)}
        // A size set by hand has no name of its own.
        valueText={tiers.exact ? t("fontSizeValue", { value: tiers.values.fontSizePx }) : undefined}
        options={sizes.map((option) => ({
          ...option,
          specimen: (
            <span
              style={{
                fontFamily,
                fontWeight,
                fontSize: `calc(${READER_FONT_SIZE_REM[option.value]} * ${layout === "row" ? 0.82 : 1})`,
              }}
            >
              {character}
            </span>
          ),
        }))}
        onChange={(fontSize) => tiers.choose("fontSize", fontSize)}
      />
      <ChoiceGroup
        layout={layout}
        label={t("fontWeight")}
        value={weight}
        options={weights}
        onChange={(next) => onChange({ ...prefs, fontWeight: next })}
      />
    </Controls>
  );
}

/** How the lines are set: spacing, indent, alignment, and the way to exact values. */
export function LayoutControls(props: AppearanceControlsProps & { onAdvanced: () => void }) {
  const { prefs, onChange, onAdvanced, layout = "track", className } = props;
  const { t } = useTranslation("reader");
  const tiers = useTiers(props);
  const lineSpacing = lineSpacingOptions(t);
  const paragraphSpacing = paragraphSpacingOptions(t);
  const textIndent = textIndentOptions(t);
  return (
    <Controls layout={layout} className={className}>
      <ChoiceGroup
        layout={layout}
        valueText={tiers.values.lineHeight.toFixed(2)}
        label={t("lineSpacing")}
        value={tiers.chosen("lineSpacing", lineSpacing)}
        options={lineSpacing}
        onChange={(value) => tiers.choose("lineSpacing", value)}
      />
      <ChoiceGroup
        layout={layout}
        valueText={t("emValue", { value: tiers.values.paragraphSpacingEm })}
        label={t("paragraphSpacing")}
        value={tiers.chosen("paragraphSpacing", paragraphSpacing)}
        options={paragraphSpacing}
        onChange={(value) => tiers.choose("paragraphSpacing", value)}
      />
      <ChoiceGroup
        layout={layout}
        label={t("textIndent")}
        value={tiers.chosen("textIndent", textIndent)}
        options={textIndent}
        onChange={(value) => tiers.choose("textIndent", value)}
      />
      <ChoiceGroup
        layout={layout}
        label={t("textAlign")}
        value={prefs.textAlign}
        options={textAlignOptions(t)}
        onChange={(textAlign) => onChange({ ...prefs, textAlign })}
      />
      {layout === "row" ? (
        <SettingsRow title={t("typographyAdvanced")} opens={{ onClick: onAdvanced }} />
      ) : (
        // oxlint-disable-next-line react/forbid-elements -- a whole row that opens a page, like the font's
        <button
          type="button"
          onClick={onAdvanced}
          className="group/more flex items-center justify-between py-1 font-sans text-sm text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg"
        >
          {t("typographyAdvanced")}
          <CaretRight
            size={16}
            aria-hidden="true"
            className="text-fg-subtle transition-colors group-hover/more:text-fg"
          />
        </button>
      )}
    </Controls>
  );
}

/** One measure as an exact value. */
function ExactSlider({ of, ...props }: AppearanceControlsProps & { of: Tier }) {
  const { t } = useTranslation("reader");
  const layout = props.layout === "row" ? "row" : "stacked";
  const { values, set } = useTiers(props);
  const limits = READER_CUSTOM_TYPOGRAPHY_LIMITS;
  if (of === "fontSize")
    return (
      <Slider
        layout={layout}
        label={t("fontSize")}
        value={values.fontSizePx}
        {...limits.fontSizePx}
        onChange={(fontSizePx) => set({ fontSizePx })}
        formatValue={(value) => t("fontSizeValue", { value })}
      />
    );
  if (of === "lineSpacing")
    return (
      <Slider
        layout={layout}
        label={t("lineSpacing")}
        value={values.lineHeight}
        {...limits.lineHeight}
        onChange={(lineHeight) => set({ lineHeight })}
        formatValue={(value) => value.toFixed(2)}
      />
    );
  if (of === "paragraphSpacing")
    return (
      <Slider
        layout={layout}
        label={t("paragraphSpacing")}
        value={values.paragraphSpacingEm}
        {...limits.paragraphSpacingEm}
        onChange={(paragraphSpacingEm) => set({ paragraphSpacingEm })}
        formatValue={(value) => t("emValue", { value })}
      />
    );
  if (of === "textIndent")
    return (
      <Slider
        layout={layout}
        label={t("textIndentAmount")}
        value={values.textIndentEm ?? 0}
        {...limits.textIndentEm}
        onChange={(textIndentEm) => set({ textIndentEm })}
        formatValue={(value) =>
          values.textIndentEm === null ? t("textIndentOption.book") : t("indentValue", { value })
        }
      />
    );
  // Two pages have no room for as wide a margin as one: past theirs the control would move nothing.
  const narrowest =
    100 -
    2 *
      (props.prefs.readingMode === "paginated-double" ? 100 * SPREAD_MAX_OUTER_FRACTION : limits.pageMarginPercent.max);
  return (
    <Slider
      layout={layout}
      // The margin is what is stored; what it leaves between the two sides is what is set here.
      label={t("textWidth")}
      value={Math.max(narrowest, 100 - 2 * values.pageMarginPercent)}
      min={narrowest}
      max={100 - 2 * limits.pageMarginPercent.min}
      step={2 * limits.pageMarginPercent.step}
      onChange={(width) => set({ pageMarginPercent: (100 - width) / 2 })}
      formatValue={(value) => t("percentValue", { value })}
    />
  );
}

/** Back from values set by hand to the named ones; nothing while none is set. */
function RestorePresets({ prefs, onChange }: AppearanceControlsProps) {
  const { t } = useTranslation("reader");
  if (prefs.typographyMode !== "custom") return null;
  return (
    <Button
      variant="link"
      className="self-start text-sm"
      onClick={() => onChange({ ...prefs, typographyMode: "preset", customTypography: undefined })}
    >
      {t("typographyRestore")}
    </Button>
  );
}

/** Every measure as an exact value. Moving one is all it takes to use it. */
export function AdvancedControls({ className, ...props }: AppearanceControlsProps) {
  const sliders = (Object.keys(EXACT) as Tier[]).map((tier) => <ExactSlider key={tier} of={tier} {...props} />);
  if (props.layout === "row")
    return (
      <div className={cn("flex flex-col gap-4", className)}>
        <Plate>{sliders}</Plate>
        <RestorePresets {...props} />
      </div>
    );
  return (
    <div className={cn("flex flex-col gap-5", className)}>
      {sliders}
      <RestorePresets {...props} />
    </div>
  );
}

/** The page itself: its color, how wide the text runs on it, and how it turns. */
export function PageControls(props: AppearanceControlsProps & { more?: ReactNode }) {
  const { prefs, onChange, layout = "track", className } = props;
  const { t } = useTranslation("reader");
  const tiers = useTiers(props);
  const textWidth = textWidthOptions(t);
  return (
    <Controls layout={layout} className={className}>
      <PageColorChoice layout={layout === "row" ? "row" : "swatches"} prefs={prefs} onChange={onChange} />
      <ChoiceGroup
        layout={layout}
        valueText={t("percentValue", { value: 100 - 2 * tiers.values.pageMarginPercent })}
        label={t("textWidth")}
        value={tiers.chosen("pageMargins", textWidth)}
        options={textWidth}
        onChange={(value) => tiers.choose("pageMargins", value)}
      />
      <ChoiceGroup
        layout={layout}
        label={t("readingMode")}
        value={prefs.readingMode}
        options={readingModeOptions(t)}
        onChange={(readingMode) => onChange({ ...prefs, readingMode })}
      />
      {props.more}
    </Controls>
  );
}
