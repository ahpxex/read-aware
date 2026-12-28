import { useAtom, useAtomValue } from "jotai";
import { ChoiceGroup, SettingsRow, Stack, Toggle } from "@read-aware/ui";
import { appSettingsAtom, contentTypographyAtom } from "@/state/ui";
import { useTranslation } from "@/i18n";
import { contributionText } from "@/i18n/plugin-text";
import { toPluginRef } from "@/features/plugins/lib/plugin-theme";
import { pluginThemesAtom } from "@/features/plugins/state/plugin-store";
import { FontField } from "../components/FontField";
import { OptionStepperRow } from "../components/OptionStepperRow";
import { SettingsGroup } from "../components/SettingsGroup";
import { SettingsPage } from "../components/SettingsPage";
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
  const einkDescription =
    settings.eink === "auto" && einkPanelDetected()
      ? `${t("appearance.eink.description")} ${t("appearance.eink.detected")}`
      : t("appearance.eink.description");

  const contentSizeOptions: { value: ContentFontSize; label: string }[] = CONTENT_FONT_SIZES.map((value) => ({
    value,
    label: tReader(`fontSizeOption.${value}`),
  }));
  const contentSpacingOptions: { value: ReaderLineSpacing; label: string }[] = LINE_SPACINGS.map((value) => ({
    value,
    label: tReader(`lineSpacingOption.${value}`),
  }));

  const themeOptions: { value: AppThemePreference; label: string }[] = [
    ...THEME_VALUES.map((value) => ({
      value,
      label: t(`appearance.themeOptions.${value}`),
    })),
    // Plugin skins (ui:themes contributions with an app part) join the fixed
    // choices; their labels are plugin-owned copy, not catalog strings.
    ...pluginThemes
      .filter((theme) => theme.app)
      .map((theme) => ({
        value: toPluginRef(theme.pluginId, theme.id) as AppThemePreference,
        label: contributionText(theme.name),
      })),
  ];

  return (
    <SettingsPage title={t("appearance.title")} description={t("appearance.description")}>
      <SettingsGroup
        title={t("appearance.theme.title")}
        description={eink ? t("appearance.theme.einkDescription") : t("appearance.theme.description")}
      >
        <ChoiceGroup
          value={settings.theme}
          options={themeOptions}
          disabled={eink}
          onChange={(theme) => setSettings({ ...settings, theme })}
        />
      </SettingsGroup>

      <SettingsGroup title={t("appearance.eink.group")}>
        <SettingsRow
          borderless
          title={t("appearance.eink.title")}
          description={einkDescription}
          control={
            <Toggle
              aria-label={t("appearance.eink.title")}
              checked={eink}
              onChange={(on) => setSettings({ ...settings, eink: on ? "on" : "off" })}
            />
          }
        />
      </SettingsGroup>

      {/* Content typography — the chat transcript, notes, and plugin markdown.
          Deliberately not the chrome: nav, buttons, and labels keep their own
          scale so a larger reading size never reflows the furniture. */}
      <SettingsGroup title={t("appearance.contentType.title")} description={t("appearance.contentType.description")}>
        <Stack gap="lg">
          <ContentTypographyPreview />
          <SettingsRow
            borderless
            title={t("appearance.contentType.follow.title")}
            description={t("appearance.contentType.follow.description")}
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
                  borderless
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

      <SettingsGroup title={t("appearance.motion")}>
        <SettingsRow
          borderless
          title={t("appearance.reduceMotion.title")}
          description={eink ? t("appearance.reduceMotion.einkDescription") : t("appearance.reduceMotion.description")}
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
    </SettingsPage>
  );
}
