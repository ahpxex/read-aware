/**
 * The plugins feature's public surface without its interface: what plugins
 * registered, and which of them are installed and run. The reader, the
 * settings and the layers below them read it where there is no plugin
 * component to draw; the index exports those.
 */
export {
  contentProvidersAtom,
  getSettingsOptionsProvider,
  headerActionsAtom,
  pluginAgentContextProvidersAtom,
  pluginCommandsAtom,
  pluginFontsAtom,
  pluginMemoryCandidateProvidersAtom,
  pluginThemesAtom,
  pluginToolsAtom,
  readerModesAtom,
  selectionActionsAtom,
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
