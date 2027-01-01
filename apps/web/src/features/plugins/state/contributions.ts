/**
 * The contribution registries: one per point a plugin can add something at.
 *
 * Jotai atoms on the default store so both worlds reach the same state: the
 * plugin host (non-React, during activate/deactivate) registers and disposes
 * contributions imperatively; surfaces subscribe with `useAtomValue` and update
 * reactively, which is what makes enable/disable instant.
 */
import { atom } from "jotai";
import { eventCause, mergeEventCauses, type DomainActor } from "@/platform/domain-actor";
import type { VirtualBookContent } from "@/features/reader/runtime";
import type {
  ContributionBrand,
  ContributionKey,
  PluginFormValues,
  PluginSelectOption,
  PluginView,
  RegisteredCommand,
  RegisteredComposerAction,
  RegisteredContextAction,
  RegisteredAgentContextProvider,
  RegisteredAgentRetrievalProvider,
  RegisteredBookLabels,
  RegisteredContentsLabels,
  RegisteredHeaderAction,
  RegisteredPluginFont,
  RegisteredVoiceProvider,
  RegisteredPluginTheme,
  RegisteredPageContent,
  RegisteredReaderMode,
  RegisteredReaderStatusItem,
  RegisteredBlock,
  RegisteredSelectionAction,
  RegisteredSearchSource,
  RegisteredShelfFacet,
  RegisteredTool,
  RegisteredMemoryCandidateProvider,
} from "../lib/plugin-types";
import { createContributionRegistry } from "./contribution-registry";
import { createInteractiveContributionRegistry } from "./interactive-contribution-registry";

/** A plugin's own settings page: one per plugin. */
type RegisteredSettingsPage = ContributionBrand & { view(): PluginView | Promise<PluginView> };

const selectionActionsRegistry = createInteractiveContributionRegistry<RegisteredSelectionAction>(
  "selectionActions",
  "run",
);
const headerActionsRegistry = createInteractiveContributionRegistry<RegisteredHeaderAction>("headerActions", "view");
const settingsPageRegistry = createInteractiveContributionRegistry<RegisteredSettingsPage>("settingsPage", "view");
const contextActionsRegistry = createInteractiveContributionRegistry<RegisteredContextAction>("contextActions", "run");
const composerActionsRegistry = createInteractiveContributionRegistry<RegisteredComposerAction>(
  "composerActions",
  "run",
);
const readerModesRegistry = createContributionRegistry<RegisteredReaderMode>("readerModes");
const pageContentsRegistry = createInteractiveContributionRegistry<RegisteredPageContent>("pageContents", "provide");
const readerStatusRegistry = createInteractiveContributionRegistry<RegisteredReaderStatusItem>(
  "readerStatus",
  "provide",
);
const contentsLabelsRegistry = createInteractiveContributionRegistry<RegisteredContentsLabels>(
  "contentsLabels",
  "provide",
);
const bookLabelsRegistry = createInteractiveContributionRegistry<RegisteredBookLabels>("bookLabels", "provide");
const shelfFacetsRegistry = createInteractiveContributionRegistry<RegisteredShelfFacet>("shelfFacets", "provide");
const blocksRegistry = createInteractiveContributionRegistry<RegisteredBlock>("blocks", "view");
const searchSourcesRegistry = createInteractiveContributionRegistry<RegisteredSearchSource>("searchSources", "search");
const commandsRegistry = createInteractiveContributionRegistry<RegisteredCommand>("commands", "run");
const toolsRegistry = createInteractiveContributionRegistry<RegisteredTool>("agentTools", "execute");
const agentContextProvidersRegistry =
  createContributionRegistry<RegisteredAgentContextProvider>("agentContextProviders");
const agentRetrievalProvidersRegistry =
  createContributionRegistry<RegisteredAgentRetrievalProvider>("agentRetrievalProviders");
const memoryCandidateProvidersRegistry =
  createContributionRegistry<RegisteredMemoryCandidateProvider>("memoryCandidateProviders");
const themesRegistry = createContributionRegistry<RegisteredPluginTheme>("themes");
const fontsRegistry = createContributionRegistry<RegisteredPluginFont>("fonts");
const voiceProvidersRegistry = createContributionRegistry<RegisteredVoiceProvider>("voiceProviders");

export const selectionActionsAtom = selectionActionsRegistry.atom;
/** One entry per registration, so that what shows a page knows it for the same one. */
const blockPages = new WeakMap<RegisteredBlock, RegisteredHeaderAction>();
function blockPage(block: RegisteredBlock): RegisteredHeaderAction {
  let page = blockPages.get(block);
  if (!page) {
    const { key, pluginId, pluginName, id, title, icon, state, view } = block;
    page = {
      ...{ key, pluginId, pluginName, id, title, icon, state, block },
      surface: "shelf",
      presentation: "page",
      view: async () => (await view({ place: "page" })) ?? { kind: "blocks", blocks: [] },
    };
    blockPages.set(block, page);
  }
  return page;
}

/** What plugins put into the header, and the pages made of their blocks, which are reached from there too. */
export const headerActionsAtom = atom(
  (get) => {
    const actions = get(headerActionsRegistry.atom);
    const blocks = get(blocksRegistry.atom);
    const pages = blocks.filter(({ places }) => places.includes("page"));
    if (pages.length === 0) return actions;
    const all = [...actions, ...pages.map(blockPage)];
    const sources = [actions, blocks];
    return sources.every(eventCause) ? mergeEventCauses(sources, all) : all;
  },
  (_get, set, actions: RegisteredHeaderAction[]) => set(headerActionsRegistry.atom, actions),
);
export const pluginSettingsPagesAtom = settingsPageRegistry.atom;
export const contextActionsAtom = contextActionsRegistry.atom;
export const composerActionsAtom = composerActionsRegistry.atom;
export const readerModesAtom = readerModesRegistry.atom;
export const pageContentsAtom = pageContentsRegistry.atom;
export const readerStatusAtom = readerStatusRegistry.atom;
export const contentsLabelsAtom = contentsLabelsRegistry.atom;
export const bookLabelsAtom = bookLabelsRegistry.atom;
export const shelfFacetsAtom = shelfFacetsRegistry.atom;
export const blocksAtom = blocksRegistry.atom;
export const searchSourcesAtom = searchSourcesRegistry.atom;
export const pluginCommandsAtom = commandsRegistry.atom;
export const pluginToolsAtom = toolsRegistry.atom;
export const pluginAgentContextProvidersAtom = agentContextProvidersRegistry.atom;
export const pluginAgentRetrievalProvidersAtom = agentRetrievalProvidersRegistry.atom;
export const pluginMemoryCandidateProvidersAtom = memoryCandidateProvidersRegistry.atom;
export const pluginThemesAtom = themesRegistry.atom;
export const pluginFontsAtom = fontsRegistry.atom;
export const voiceProvidersAtom = voiceProvidersRegistry.atom;

export const registerSettingsPageContribution = settingsPageRegistry.register;
export const registerSelectionActionContribution = selectionActionsRegistry.register;
export const registerHeaderActionContribution = headerActionsRegistry.register;
export const registerContextActionContribution = contextActionsRegistry.register;
export const registerComposerActionContribution = composerActionsRegistry.register;
export const registerReaderModeContribution = readerModesRegistry.register;
export const registerPageContentContribution = pageContentsRegistry.register;
export const registerReaderStatusContribution = readerStatusRegistry.register;
export const registerContentsLabelsContribution = contentsLabelsRegistry.register;
export const registerBookLabelsContribution = bookLabelsRegistry.register;
export const registerShelfFacetContribution = shelfFacetsRegistry.register;
export const registerBlockContribution = blocksRegistry.register;
export const registerSearchSourceContribution = searchSourcesRegistry.register;
export const registerCommandContribution = commandsRegistry.register;
export const registerToolContribution = toolsRegistry.register;
export const registerAgentContextProviderContribution = agentContextProvidersRegistry.register;
/** Cached Agent tools retain this identity, not just the reusable public key. */
export const registerAgentRetrievalProviderContribution = (
  item: RegisteredAgentRetrievalProvider,
  source?: DomainActor,
) => agentRetrievalProvidersRegistry.register({ ...item }, source);
export const registerMemoryCandidateProviderContribution = memoryCandidateProvidersRegistry.register;
export const registerThemeContribution = themesRegistry.register;
export const registerFontContribution = fontsRegistry.register;
export const registerVoiceProviderContribution = voiceProvidersRegistry.register;

/** A reader header action that opens as a panel, and is offered now. */
export const isReaderPanelAction = (action: RegisteredHeaderAction): boolean =>
  action.surface === "reader" && action.presentation === "panel" && action.state?.visible !== false;

export function isReaderPanelRegistered(key: ContributionKey): boolean {
  return headerActionsRegistry.find((action) => action.key === key && isReaderPanelAction(action)) !== null;
}

/**
 * The bound options source of one declared `dynamicOptions` select field
 * (`ctx.contributions.settingsOptions.register`). The settings form looks its
 * provider up at resolve time; it still shares the same registry lifecycle.
 */
export type RegisteredSettingsOptions = {
  key: ContributionKey;
  pluginId: string;
  fieldId: string;
  resolve: (values: PluginFormValues) => Promise<PluginSelectOption[]>;
};

const settingsOptionsRegistry = createContributionRegistry<RegisteredSettingsOptions>("settingsOptions");

export const registerSettingsOptionsContribution = settingsOptionsRegistry.register;

export function getSettingsOptionsProvider(pluginId: string, fieldId: string): RegisteredSettingsOptions | null {
  return settingsOptionsRegistry.find((provider) => provider.pluginId === pluginId && provider.fieldId === fieldId);
}

export type RegisteredContentProvider = {
  key: ContributionKey;
  pluginId: string;
  providerId: string;
  load: (bookKey: string) => Promise<VirtualBookContent>;
};

const contentProvidersRegistry = createContributionRegistry<RegisteredContentProvider>("contentProviders");

export const contentProvidersAtom = contentProvidersRegistry.atom;

export const registerContentProviderContribution = contentProvidersRegistry.register;

export function getContentProvider(pluginId: string, providerId: string): RegisteredContentProvider | null {
  return contentProvidersRegistry.find(
    (provider) => provider.pluginId === pluginId && provider.providerId === providerId,
  );
}

/** A book-information source: one per plugin, its values kept as `plugin:<pluginId>`. */
export type RegisteredMetadataProvider = {
  key: ContributionKey;
  pluginId: string;
  /** Display name, as the source of the values it provides. */
  name: import("@read-aware/plugin-types").PluginText;
  /** Declared extension fields, by full key (`<pluginId>.<key>`). */
  fields: Array<{
    key: string;
    label: import("@read-aware/plugin-types").PluginText;
    type: import("@read-aware/plugin-types").PluginMetadataField["type"];
    max?: number;
  }>;
  automatic: boolean;
  /** Whether the plugin's book grant reaches this book; a provider sees no other. */
  covers: (bookId: string) => boolean;
  lookup: (
    book: import("@read-aware/plugin-types").PluginMetadataBook,
    signal: AbortSignal,
  ) => Promise<import("@read-aware/core").MetadataFields>;
  /** Present when the provider finds covers: the image's bytes (already size-checked), or null for none. */
  lookupCover?: (
    book: import("@read-aware/plugin-types").PluginMetadataBook,
    signal: AbortSignal,
  ) => Promise<Uint8Array | null>;
};

const metadataProvidersRegistry = createContributionRegistry<RegisteredMetadataProvider>("metadataProviders");

export const metadataProvidersAtom = metadataProvidersRegistry.atom;

export const registerMetadataProviderContribution = metadataProvidersRegistry.register;

export function listMetadataProviders(): RegisteredMetadataProvider[] {
  return metadataProvidersRegistry.list();
}

/** Refresh one provider's voice snapshot in place (settings changed). */
export function updateVoiceProviderVoices(
  key: ContributionKey,
  voices: RegisteredVoiceProvider["voices"],
  expected: RegisteredVoiceProvider,
  source?: DomainActor,
): RegisteredVoiceProvider | null {
  let replacement: RegisteredVoiceProvider | null = null;
  voiceProvidersRegistry.update(
    key,
    (entry) => {
      if (entry !== expected) return entry;
      replacement = { ...entry, voices };
      return replacement;
    },
    source,
  );
  return replacement;
}

/** Snapshot of the enabled plugins' agent tools (read per agent build). */
export function getRegisteredPluginTools(): RegisteredTool[] {
  return toolsRegistry.list();
}

export function getRegisteredAgentContextProviders(): RegisteredAgentContextProvider[] {
  return agentContextProvidersRegistry.list();
}

export function getRegisteredAgentRetrievalProviders(): RegisteredAgentRetrievalProvider[] {
  return agentRetrievalProvidersRegistry.list();
}

export function getRegisteredMemoryCandidateProviders(): RegisteredMemoryCandidateProvider[] {
  return memoryCandidateProvidersRegistry.list();
}
