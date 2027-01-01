import { useAtom, useAtomValue } from "jotai";
import { ChoiceGroup, Plate, Select, SettingsRow, Toggle } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import {
  effectiveReaderSettingsAtom,
  pageTurnSettingsAtom,
  readerPreferencesAtom,
  selectionSettingsAtom,
} from "@/state/ui";
import { isAndroid } from "@/platform/environment";
import { AppearanceTabs } from "../components/AppearanceTabs";
import { ReaderBackgroundLayer } from "../components/ReaderBackgroundLayer";
import { SettingsPage } from "../components/SettingsPage";
import { getReaderPreviewStyle } from "../lib/reader-css";
import { readerFontSizeAdjust } from "../lib/reader-x-height";
import { type ReaderPalette } from "../lib/reader-theme";
import type { PageTurnTapZoneWidth, PageTurnTapZones, VolumeKeyDirection } from "@/domain/settings/page-turn-settings";
import { useReaderPalette } from "../hooks/useReaderPalette";
import { useRegisteredPluginFont } from "../hooks/usePluginFonts";
import { useSettingsNavigation } from "../state/settings-navigation-context";

export function ReadingPanel() {
  const { t } = useTranslation("settings");
  const { tab } = useSettingsNavigation();
  const [prefs, setPrefs] = useAtom(readerPreferencesAtom);
  const effective = useAtomValue(effectiveReaderSettingsAtom);
  const previewPalette = useReaderPalette(effective.theme);
  const previewPluginFont = useRegisteredPluginFont(effective.fontFamily);

  return (
    <SettingsPage
      title={t("reading.title")}
      // Every control below shows its effect without scrolling back up.
      pinned
      opening={
        <ReadingPreview
          palette={previewPalette}
          style={getReaderPreviewStyle(effective, {
            palette: previewPalette,
            pluginFont: previewPluginFont,
            fontSizeAdjust: readerFontSizeAdjust(effective.fontFamily),
          })}
        />
      }
    >
      <AppearanceTabs
        // A link to another tab of this page opens it there.
        key={tab}
        surface="page"
        initialTab={tab}
        prefs={prefs}
        onChange={setPrefs}
        more={[
          {
            label: t("reading.controls"),
            content: (
              <Plate>
                <PageTurnControls />
                <SelectionControls />
              </Plate>
            ),
          },
        ]}
      />
    </SettingsPage>
  );
}

/** Tap zones and volume keys: device-local input habits, never per book. */
function PageTurnControls() {
  const { t } = useTranslation("settings");
  const [pageTurn, setPageTurn] = useAtom(pageTurnSettingsAtom);
  const tapZoneOptions: { value: PageTurnTapZones; label: string }[] = [
    { value: "off", label: t("reading.pageTurn.tapZones.off") },
    { value: "sides", label: t("reading.pageTurn.tapZones.sides") },
    { value: "forward", label: t("reading.pageTurn.tapZones.forward") },
  ];
  const tapZoneWidthOptions: { value: PageTurnTapZoneWidth; label: string }[] = [
    { value: "narrow", label: t("reading.pageTurn.tapZoneWidth.narrow") },
    { value: "medium", label: t("reading.pageTurn.tapZoneWidth.medium") },
    { value: "wide", label: t("reading.pageTurn.tapZoneWidth.wide") },
  ];
  const volumeKeyDirectionOptions: { value: VolumeKeyDirection; label: string }[] = [
    { value: "down-forward", label: t("reading.pageTurn.volumeKeyDirection.downForward") },
    { value: "up-forward", label: t("reading.pageTurn.volumeKeyDirection.upForward") },
  ];

  return (
    <>
      <SettingsRow
        title={t("reading.pageTurn.tapZones.label")}
        control={
          <Select
            variant="row"
            ariaLabel={t("reading.pageTurn.tapZones.label")}
            value={pageTurn.tapZones}
            options={tapZoneOptions}
            onChange={(tapZones) => setPageTurn({ ...pageTurn, tapZones: tapZones as PageTurnTapZones })}
          />
        }
      />
      <ChoiceGroup
        layout="row"
        label={t("reading.pageTurn.tapZoneWidth.label")}
        value={pageTurn.tapZoneWidth}
        options={tapZoneWidthOptions}
        disabled={pageTurn.tapZones === "off"}
        onChange={(tapZoneWidth) => setPageTurn({ ...pageTurn, tapZoneWidth })}
      />
      {/* Only Android can capture the volume buttons. */}
      {isAndroid() && (
        <>
          <SettingsRow
            title={t("reading.pageTurn.volumeKeys.title")}
            hint={t("reading.pageTurn.volumeKeys.description")}
            control={
              <Toggle
                aria-label={t("reading.pageTurn.volumeKeys.title")}
                checked={pageTurn.volumeKeys}
                onChange={(volumeKeys) => setPageTurn({ ...pageTurn, volumeKeys })}
              />
            }
          />
          <ChoiceGroup
            layout="row"
            label={t("reading.pageTurn.volumeKeyDirection.label")}
            value={pageTurn.volumeKeyDirection}
            options={volumeKeyDirectionOptions}
            onChange={(volumeKeyDirection) => setPageTurn({ ...pageTurn, volumeKeyDirection })}
          />
        </>
      )}
    </>
  );
}

/** Smart selection: a device-local selection habit, never per book. */
function SelectionControls() {
  const { t } = useTranslation("settings");
  const [selection, setSelection] = useAtom(selectionSettingsAtom);
  return (
    <SettingsRow
      title={t("reading.selection.snapToText.title")}
      hint={t("reading.selection.snapToText.description")}
      control={
        <Toggle
          aria-label={t("reading.selection.snapToText.title")}
          checked={selection.snapToText}
          onChange={(snapToText) => setSelection({ ...selection, snapToText })}
        />
      }
    />
  );
}

/**
 * A page of a book as it is set now. It is a picture, not something to read
 * through: it never scrolls, and it keeps to one height whatever the type size,
 * for it is pinned and the controls under it need their room. Text that does
 * not fit goes where a page's would, on to a next column out of sight, so the
 * last line shown is always a whole one. (The column asks for more width than
 * there is and takes what there is: WebKit makes no columns for a count of one.)
 * Whose words they are stays below.
 */
function ReadingPreview({ style, palette }: { style: React.CSSProperties; palette: ReaderPalette }) {
  const { t } = useTranslation("settings");
  return (
    <section
      aria-label={t("reading.previewLabel")}
      className="relative overflow-hidden rounded-surface border border-border transition-colors"
      style={style}
    >
      <ReaderBackgroundLayer palette={palette} />
      <div className="relative px-6 py-4">
        <blockquote className="ra-page-specimen m-0 max-h-[min(14rem,30vh)] columns-[100rem] gap-12 overflow-hidden [column-fill:auto] [orphans:1] [widows:1]">
          <p className="m-0" style={{ textIndent: "var(--ra-reader-preview-text-indent)" }}>
            {t("reading.previewText")}
          </p>
          <p
            className="m-0"
            style={{
              marginBlockStart: "var(--ra-reader-preview-paragraph-spacing)",
              textIndent: "var(--ra-reader-preview-text-indent)",
            }}
          >
            {t("reading.previewTextSecondary")}
          </p>
        </blockquote>
        <p className="mt-3 mb-0 font-sans text-caption leading-5 opacity-70">{t("reading.previewSource")}</p>
      </div>
    </section>
  );
}
