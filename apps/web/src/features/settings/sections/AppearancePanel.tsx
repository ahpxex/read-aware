import { useAtom, useAtomValue } from "jotai";
import { ChoiceGroup, SettingsRow, Stack, SwatchGroup, Toggle } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { appSettingsAtom, contentTypographyAtom } from "@/state/ui";
import { useTranslation } from "@/i18n";
import { contributionText } from "@/i18n/plugin-text";
import { toPluginRef } from "@/features/plugins/lib/plugin-theme";
import { pluginThemesAtom } from "@/features/plugins/state/plugin-store";
import { FontField } from "../components/FontField";
import { OptionStepperRow } from "../components/OptionStepperRow";
import { SettingsGroup } from "../components/SettingsGroup";
import { SettingsPage } from "../components/SettingsPage";
import { appThemeSwatch } from "../lib/app-theme-swatch";
import { isEinkActive, type AppThemePreference } from "../lib/app-settings";
import { einkPanelDetected } from "@/platform/display-profile";
import { CONTENT_FONT_SIZES, type ContentFontSize } from "../lib/content-typography";
import type { ReaderFontFamily, ReaderLineSpacing } from "../lib/reader-settings";
import { ContentTypographyPreview } from "../components/ContentTypographyPreview";

const THEME_VALUES = ["system", "light", "dark"] as const;
const LINE_SPACINGS = ["compact", "comfortable", "relaxed"] as const;

export function AppearancePanel() {
  const { t } = useTranslation("settings");
  const { t: tReader } = useTranslation("reader");
  const [settings, setSettings] = useAtom(appSettingsAtom);
  const [content, setContent] = useAtom(contentTypographyAtom);
  const pluginThemes = useAtomValue(pluginThemesAtom);
  // E-ink mode pins the chrome to its light high-contrast tokens and keeps
  // motion off, so the theme and motion choices stand aside while it is on.
  const eink = isEinkActive(settings);

  const contentSizeOptions: { value: ContentFontSize; label: string }[] = CONTENT_FONT_SIZES.map((value) => ({
    value,
    label: tReader(`fontSizeOption.${value}`),
  }));
  const contentSpacingOptions: { value: ReaderLineSpacing; label: string }[] = LINE_SPACINGS.map((value) => ({
    value,
    label: tReader(`lineSpacingOption.${value}`),
  }));

  const themeOptions = [
    ...THEME_VALUES.map((value) => ({
      value: value as AppThemePreference,
      label: t(`appearance.themeOptions.${value}`),
      ...appThemeSwatch(value),
    })),
    // Plugin skins (ui:themes contributions with an app part) join the fixed
    // choices; their labels are plugin-owned copy, not catalog strings.
    ...pluginThemes
      .filter((theme) => theme.app)
      .map((theme) => ({
        value: toPluginRef(theme.pluginId, theme.id) as AppThemePreference,
        label: contributionText(theme.name),
        ...appThemeSwatch(theme),
      })),
  ];

  return (
    <SettingsPage title={t("appearance.title")} description={t("appearance.description")}>
      <SettingsGroup>
        <SwatchGroup
          label={t("appearance.theme.title")}
          spread
          // As far apart as the page's colors stand in Reading.
          className={cn("pb-3", themeOptions.length > 3 ? "max-w-sm" : "max-w-52")}
          value={settings.theme}
          options={themeOptions}
          disabled={eink}
          onChange={(theme) => setSettings({ ...settings, theme })}
        />
        <SettingsRow
          title={t("appearance.eink.title")}
          hint={t("appearance.eink.description")}
          description={settings.eink === "auto" && einkPanelDetected() ? t("appearance.eink.detected") : undefined}
          control={
            <Toggle
              aria-label={t("appearance.eink.title")}
              checked={eink}
              onChange={(on) => setSettings({ ...settings, eink: on ? "on" : "off" })}
            />
          }
        />
        <SettingsRow
          title={t("appearance.reduceMotion.title")}
          description={eink ? t("appearance.reduceMotion.einkDescription") : undefined}
          control={
            <Toggle
              aria-label={t("appearance.reduceMotion.title")}
              checked={eink || settings.motion === "reduced"}
              disabled={eink}
              onChange={(reduced) => setSettings({ ...settings, motion: reduced ? "reduced" : "system" })}
            />
          }
        />
      </SettingsGroup>

      {/* Content typography — the chat transcript, notes, and plugin markdown.
          Deliberately not the chrome: nav, buttons, and labels keep their own
          scale so a larger reading size never reflows the furniture. */}
      <SettingsGroup title={t("appearance.contentType.title")} hint={t("appearance.contentType.description")}>
        <Stack gap="lg">
          <ContentTypographyPreview />
          <SettingsRow
            title={t("appearance.contentType.follow.title")}
            hint={t("appearance.contentType.follow.description")}
            control={
              <Toggle
                aria-label={t("appearance.contentType.follow.title")}
                checked={content.followReader}
                onChange={(followReader) => setContent({ ...content, followReader })}
              />
            }
          />
          {/* The detached controls are absent, not disabled, while following:
              a row of dead options invites clicks that do nothing. */}
          {!content.followReader && (
            <>
              <FontField
                value={content.fontFamily}
                defaultLabel={t("appearance.contentType.appDefaultFont")}
                onChange={(fontFamily: ReaderFontFamily | null) => setContent({ ...content, fontFamily })}
              />
              <div>
                <OptionStepperRow
                  label={t("appearance.contentType.fontSize")}
                  value={content.fontSize}
                  options={contentSizeOptions}
                  onChange={(fontSize) => setContent({ ...content, fontSize })}
                  decrementLabel={tReader("fontSizeSmaller")}
                  incrementLabel={tReader("fontSizeLarger")}
                />
                <ChoiceGroup
                  layout="row"
                  label={t("appearance.contentType.lineSpacing")}
                  value={content.lineSpacing}
                  options={contentSpacingOptions}
                  onChange={(lineSpacing) => setContent({ ...content, lineSpacing })}
                />
              </div>
            </>
          )}
        </Stack>
      </SettingsGroup>
    </SettingsPage>
  );
}
