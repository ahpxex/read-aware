/**
 * The plugins feature's public surface without its interface: what plugins
 * registered, and which of them are installed and run. The reader, the
 * settings and the layers below them read it where there is no plugin
 * component to draw; the index exports those.
 */
export {
  bookLabelsAtom,
  searchSourcesAtom,
  contentProvidersAtom,
  contentsLabelsAtom,
  getSettingsOptionsProvider,
  composerActionsAtom,
  headerActionsAtom,
  pluginAgentContextProvidersAtom,
  pluginCommandsAtom,
  pluginFontsAtom,
  pluginMemoryCandidateProvidersAtom,
  pluginThemesAtom,
  pluginToolsAtom,
  readerModesAtom,
  readerStatusAtom,
  selectionActionsAtom,
  shelfFacetsAtom,
  voiceProvidersAtom,
} from "./state/contributions";
export {
  activeReaderModeSourceAtom,
  releaseActiveReaderMode,
  setActiveReaderMode,
  textUnitReaderModeAtom,
} from "./state/reader-mode-selection";
export { installedPluginsAtom, pluginsReadyAtom } from "./state/installed-plugins";
export { getPluginBookAccess } from "./state/plugin-book-access";
export { requestInstallConsent } from "./state/install-consent";
export { actionEnabled, actionVisible } from "./lib/plugin-action-state";
export type {
  RegisteredBookLabels,
  RegisteredReaderStatusItem,
  RegisteredComposerAction,
  RegisteredSearchSource,
  RegisteredShelfFacet,
} from "./lib/plugin-types";
export type { PluginContentsEntry, PluginReaderPlace, PluginShelfGroups } from "@read-aware/plugin-types";
