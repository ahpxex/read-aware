import type { ParseKeys } from "i18next";
import type { SettingsRequest } from "@/state/settings-location";
import { isAndroid, isMobileOS, isTauri } from "@/platform/environment";

/** A setting the app's own pages show: what its row is called there, and where that is. */
export type OwnSetting = {
  label: ParseKeys<["settings", "reader"]>;
  /** What else it may be looked for as, where its name alone does not say. */
  words?: ParseKeys<["settings", "reader"]>;
  at: SettingsRequest;
  /** Whether this device's page has the row. */
  here?: () => boolean;
};

const desktop = () => !isMobileOS();
const desktopApp = () => isTauri() && !isMobileOS();

/**
 * The rows of the settings pages, in the order of the pages. A row added to a
 * page is added here as well, or the app's search does not know it; the pages
 * themselves and the plugins' settings come from where they are declared
 * (`useSettingsEntries`).
 */
export const OWN_SETTINGS: readonly OwnSetting[] = [
  { label: "settings:general.startView", at: "general" },
  { label: "settings:general.language", at: "general" },
  { label: "settings:general.desktopIntegration.launchAtStartup.title", at: "general", here: desktopApp },
  { label: "settings:general.desktopIntegration.keepRunningInBackground.title", at: "general", here: desktopApp },
  { label: "settings:general.desktopIntegration.fileAssociations.title", at: "general", here: desktop },
  { label: "settings:general.desktopIntegration.commandLineTool.title", at: "general", here: desktopApp },

  { label: "settings:appearance.themeOptions.light", words: "settings:appearance.themeWords", at: "appearance" },
  { label: "settings:appearance.themeOptions.dark", words: "settings:appearance.themeWords", at: "appearance" },
  { label: "settings:appearance.eink.title", at: "appearance" },
  { label: "settings:appearance.reduceMotion.title", at: "appearance" },
  { label: "settings:appearance.contentType.title", at: "appearance" },

  { label: "settings:font.label", at: { page: "reading", tab: "text" } },
  { label: "reader:fontSize", at: { page: "reading", tab: "text" } },
  { label: "reader:fontWeight", at: { page: "reading", tab: "text" } },
  { label: "reader:lineSpacing", at: { page: "reading", tab: "layout" } },
  { label: "reader:paragraphSpacing", at: { page: "reading", tab: "layout" } },
  { label: "reader:textIndent", at: { page: "reading", tab: "layout" } },
  { label: "reader:textAlign", at: { page: "reading", tab: "layout" } },
  { label: "reader:typographyAdvanced", at: { page: "reading", tab: "layout" } },
  { label: "reader:pageColor", at: { page: "reading", tab: "page" } },
  { label: "reader:textWidth", at: { page: "reading", tab: "page" } },
  { label: "reader:readingMode", at: { page: "reading", tab: "page" } },
  { label: "reader:scrollHeaderFooter", at: { page: "reading", tab: "page" } },
  { label: "settings:reading.pageTurn.tapZones.label", at: { page: "reading", tab: "controls" } },
  { label: "settings:reading.pageTurn.tapZoneWidth.label", at: { page: "reading", tab: "controls" } },
  { label: "settings:reading.pageTurn.volumeKeys.title", at: { page: "reading", tab: "controls" }, here: isAndroid },
  { label: "settings:reading.selection.snapToText.title", at: { page: "reading", tab: "controls" } },

  { label: "settings:aiConfig.provider", at: "ai" },
  { label: "settings:aiConfig.model", at: "ai" },
  { label: "settings:aiConfig.apiKey.label", at: "ai" },
  { label: "settings:aiConfig.separateFastModel", at: "ai" },
  { label: "settings:ai.followStreaming.title", at: "ai" },
  { label: "settings:ai.buildMemory.title", at: "ai" },
  { label: "settings:search.provider", at: "ai/webSearch" },

  { label: "settings:dataSync.plan.title", at: "account" },
  { label: "settings:accountSecurity.title", at: "account" },
  { label: "settings:accountSecurity.key.title", at: "account" },
  { label: "settings:accountDevices.title", at: "account" },
  { label: "settings:dataSync.accountPage.delete.title", at: "account" },

  { label: "settings:dataSync.dataLocation.title", at: "dataSync", here: desktopApp },
  { label: "settings:dataSync.exportDialog.title", at: "dataSync" },
  { label: "settings:dataSync.importDialog.title", at: "dataSync" },
  { label: "settings:dataSync.deleteAll.title", at: "dataSync" },

  { label: "settings:about.updates.title", at: "about" },
  { label: "settings:general.desktopIntegration.autoUpdate.title", at: "about", here: desktopApp },
  { label: "settings:about.channel.title", at: "about", here: desktopApp },
  { label: "settings:general.desktopIntegration.whatsNewDialog.title", at: "about" },
  { label: "settings:general.crashPrompt.title", at: "about" },
  { label: "settings:about.diagnostics.reportRow.title", at: "about" },
  { label: "settings:about.diagnostics.exportRow.title", at: "about/diagnostics" },
  { label: "settings:about.diagnostics.logsRow.title", at: "about/diagnostics", here: desktopApp },
  { label: "settings:about.diagnostics.repair.title", at: "about/diagnostics", here: isTauri },
];
