/**
 * The plugins feature's public surface for other features (see the
 * `features-via-public-index` dependency rule). Only what another feature
 * legitimately shares is exported here.
 */

// Settings → Plugins: why an installed plugin is not running, and the update
// that fixes an outdated one.
export { PluginActivationError } from "./components/PluginActivationError";
export { useOutdatedPluginUpdates } from "./hooks/useOutdatedPluginUpdates";
// A plugin's page reports it, and a link to the marketplace opens it there.
export { PluginReportDialog } from "./components/PluginReportDialog";
export { usePluginReport } from "./hooks/usePluginReport";
export { requestedMarketplacePluginAtom } from "./lib/marketplace-link";
// Install failures from a folder or zip share the marketplace's copy.
export { describePluginInstallFailure } from "./lib/install-failure";
// The diagnostics bundle lists what was installed beside a failing plugin.
export { pluginInventory, type PluginInventoryEntry } from "./lib/plugin-inventory";
// A plugin's settings page edits its book access; its Plugins row uninstalls it.
export {
  isValidPluginBookAccess,
  PluginBookAccessSelector,
  type PluginBookOption,
} from "./components/PluginBookAccessSelector";
export { setPluginEnabled, uninstallPlugin, updatePluginBookAccess } from "./runtime/plugin-host";
export type { InstalledPlugin, PluginBookAccess, RegisteredPluginTheme } from "./lib/plugin-types";
export { permissionLabelKey, permissionNameKey } from "./lib/plugin-types";

export {
  composerActionsAtom,
  headerActionsAtom,
  pluginSettingsPagesAtom,
  selectionActionsAtom,
} from "./state/contributions";
export { textUnitReaderModeAtom } from "./state/reader-mode-selection";
// The command palette opens what a plugin found.
export { runPluginContribution } from "./lib/run-result";
export { usePluginViewSource } from "./hooks/usePluginViewSource";
// The reader sets what plugins say about a book's paragraphs in among its text.
export { PluginViewRenderer } from "./components/PluginViewRenderer";
export { pageContentsAtom } from "./state/contributions";
export type {
  HeaderActionInput,
  PluginPageNote,
  PluginPagePassage,
  PluginPagePlacement,
  PluginPageRequest,
  RegisteredPageContent,
} from "./lib/plugin-types";
// A plugin's settings page can be pinned to the Settings rail.
export { pinnedPluginSettingsAtom, setPluginSettingsPinned } from "./lib/pinned-plugin-settings";
export { installedPluginsAtom } from "./state/installed-plugins";
// Settings → Plugins says when the installed plugins could not be listed.
export { useInstalledPluginsListing } from "./hooks/useInstalledPluginsListing";
// The `reminders` settings section is the page of the plugin that provides reminders.
export { remindersProvider } from "./runtime/reminders-provider";

// The app header renders shelf contributions (buttons, page links, overflow
// rows) on the user-arranged surfaces the menus feature resolves.
export { PluginHeaderItem } from "./components/PluginHeaderItem";
// The reader puts a plugin's own panel in the chat's place beside the book.
export { PluginReaderPanel } from "./components/PluginReaderPanel";
// Plugins' blocks at the places of the app's own pages, where the reader has them stand.
export { PluginPlace } from "./components/PluginPlace";
export { PluginBeside, PluginBesideButtons } from "./components/PluginBeside";
export { PluginBlockView } from "./components/PluginBlockView";
export { PluginBlockPage } from "./components/PluginBlockPage";
export { AppPartsContext, BlockRoomContext, type AppParts } from "./lib/app-parts";
export { PluginPageContext, type PluginPage } from "./lib/plugin-books-scope";
export { showPluginFailureToast } from "./lib/plugin-toast";
// What a plugin says of selected words by itself stands in a card beside them.
export { besidePlacement, type BesidePlacement } from "./lib/beside-placement";
export { glancingActionsAtom } from "./state/selection-glance";
export { placeBlockAtom, placedBlocksAtom } from "./state/block-places";
export { isReaderPanelAction } from "./state/contributions";
export { pluginsReadyAtom } from "./state/installed-plugins";
export { openHeaderActionDialog } from "./lib/open-header-action";
export { renderPluginIcon } from "./lib/plugin-icons";
export {
  contributionOrigin,
  contributionText,
  pluginDisplayDescription,
  pluginDisplayName,
  pluginNameText,
  pluginTextVariants,
  resolvePluginText,
  modelChoiceLabel,
  scheduleLabelText,
} from "@/i18n/plugin-text";
export { actionEnabled, actionVisible } from "./lib/plugin-action-state";
export type { RegisteredHeaderAction, RegisteredSelectionAction } from "./lib/plugin-types";
// The reader's system text actions take the same selection sources as plugin ones.
export type { SelectionActionInput, SelectionActionSource } from "./lib/plugin-types";
// The menus over selected words and marks run the plugins' selection actions.
export { selectionActionOver } from "./lib/selection-action";

// Book details show provider fields and look books up with active providers.
export { useMetadataProviders, type MetadataProviders } from "./hooks/useMetadataProviders";

// The shelf's book action menu ends with the plugins' book actions.
export { usePluginContextItems } from "./hooks/usePluginContextItems";
