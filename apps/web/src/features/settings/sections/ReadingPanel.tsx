import { useAtom, useAtomValue } from "jotai";
import { ChoiceGroup, ScrollArea, SettingsRow, Stack, Toggle } from "@read-aware/ui";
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

export function ReadingPanel() {
  const { t } = useTranslation("settings");
  const [prefs, setPrefs] = useAtom(readerPreferencesAtom);
  const effective = useAtomValue(effectiveReaderSettingsAtom);
  const previewPalette = useReaderPalette(effective.theme);
  const previewPluginFont = useRegisteredPluginFont(effective.fontFamily);

  return (
    <SettingsPage title={t("reading.title")} description={t("reading.description")}>
      <div>
        {/* Live preview pinned to the top of the scroll area, so every control
          below shows its effect without scrolling back up. The negative margins
          bleed the opaque backdrop to the panel edges, covering controls that
          scroll underneath, and a pixel of it runs over the top edge: where
          that edge falls between two pixels of the screen, a sliver of the
          controls would show above the card. It ends short of the tabs, whose
          focus ring, and the room a finger has above them, it would cover. */}
        <div className="sticky -top-px z-10 -mx-6 mb-1.5 bg-[var(--ra-main-surface-color)] px-6 pt-px pb-4.5 sm:-mx-10 sm:px-10">
          <ReadingPreview
            palette={previewPalette}
            style={getReaderPreviewStyle(effective, {
              palette: previewPalette,
              pluginFont: previewPluginFont,
              fontSizeAdjust: readerFontSizeAdjust(effective.fontFamily),
            })}
          />
        </div>

        <AppearanceTabs
          fontPicker="field"
          prefs={prefs}
          onChange={setPrefs}
          more={[
            {
              label: t("reading.controls"),
              content: (
                <Stack gap="lg">
                  <PageTurnControls />
                  <SelectionControls />
                </Stack>
              ),
            },
          ]}
        />
      </div>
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
      <ChoiceGroup
        layout="track"
        label={t("reading.pageTurn.tapZones.label")}
        value={pageTurn.tapZones}
        options={tapZoneOptions}
        onChange={(tapZones) => setPageTurn({ ...pageTurn, tapZones })}
      />
      <ChoiceGroup
        layout="track"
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
            description={t("reading.pageTurn.volumeKeys.description")}
            control={
              <Toggle
                aria-label={t("reading.pageTurn.volumeKeys.title")}
                checked={pageTurn.volumeKeys}
                onChange={(volumeKeys) => setPageTurn({ ...pageTurn, volumeKeys })}
              />
            }
          />
          <ChoiceGroup
            layout="track"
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
      className="py-0"
      title={t("reading.selection.snapToText.title")}
      description={t("reading.selection.snapToText.description")}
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

function ReadingPreview({ style, palette }: { style: React.CSSProperties; palette: ReaderPalette }) {
  const { t } = useTranslation("settings");
  return (
    <div className="relative overflow-hidden rounded-surface border border-border transition-colors" style={style}>
      <ReaderBackgroundLayer palette={palette} />
      {/* Held to a height whatever the type size: the card is pinned, and large
          text would leave the controls under it no room. The rest scrolls. */}
      <ScrollArea aria-label={t("reading.previewLabel")} className="relative max-h-[min(16rem,36vh)] px-6 py-4">
        <blockquote className="ra-page-specimen m-0">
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
          <p className="mt-3 mb-0 font-sans text-caption leading-5 opacity-70">{t("reading.previewSource")}</p>
        </blockquote>
      </ScrollArea>
    </div>
  );
}
