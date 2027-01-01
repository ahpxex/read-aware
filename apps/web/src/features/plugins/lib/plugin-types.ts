/**
 * Plugin types as the app consumes them. The public authoring contract lives
 * in `@read-aware/plugin-types` (single source of truth, mirrored into the
 * marketplace repo's TypeScript template); this module re-exports it and adds
 * the app-internal registered shapes.
 */
import type {
  PluginCommand,
  PluginComposerAction,
  PluginContextAction,
  PluginFontContribution,
  PluginHeaderAction,
  PluginManifest,
  PluginAgentContextProvider,
  PluginAgentRetrievalProvider,
  PluginMemoryCandidateProvider,
  PluginPageContent,
  PluginReaderMode,
  PluginSelectionAction,
  PluginThemeContribution,
  PluginToolDefinition,
  PluginVoice,
  PluginVoiceProvider,
  PluginBookAccess,
  PluginBookLabels,
  PluginContentsLabels,
  PluginReaderStatusItem,
  PluginBlockDeclaration,
  PluginBlockRegistration,
  PluginSearchSource,
  PluginShelfFacet,
  PluginText,
} from "@read-aware/plugin-types";

export * from "@read-aware/plugin-types";

/** `<pluginId>:<contributionId>` — unique across all plugins. */
export type ContributionKey = string;

export function contributionKey(pluginId: string, id: string): ContributionKey {
  return `${pluginId}:${id}`;
}

/**
 * i18n catalog key for a permission's one-sentence description. Permission
 * ids contain ":" (i18next's namespace separator), so catalog keys use the
 * "_" form: `library:read` → `settings.permission.library_read`.
 */
export function permissionLabelKey(permission: string): string {
  return `settings.permission.${permission.replace(/:/g, "_")}`;
}

/**
 * i18n catalog key for a permission's short noun name — what a Badge/Tag
 * carries. The sentence from `permissionLabelKey` is the description shown
 * where consent needs it spelled out (the install dialog).
 */
export function permissionNameKey(permission: string): string {
  return `settings.permissionName.${permission.replace(/:/g, "_")}`;
}

/** Whose a contribution is, as the host marks each one it holds. */
export type ContributionBrand = {
  key: ContributionKey;
  pluginId: string;
  pluginName: PluginText;
};

export type RegisteredSelectionAction = PluginSelectionAction & ContributionBrand;

export type RegisteredHeaderAction = PluginHeaderAction &
  ContributionBrand & {
    /** The button of page content (its key): the host puts the choice of its place above the view. */
    pageContent?: ContributionKey;
    /** The page of a block that can stand alone (`page`): the host shows the block, with the scope of its page. */
    block?: RegisteredBlock;
  };

export type RegisteredComposerAction = PluginComposerAction & ContributionBrand;
export type RegisteredContextAction = PluginContextAction & ContributionBrand;

/**
 * A reader mode as the HOST holds it.
 *
 * Segmentation crosses a Worker boundary even for synchronous providers.
 * The public contract also permits asynchronous providers since readerModes 1.1.
 */
export type RegisteredReaderMode = PluginReaderMode & ContributionBrand;

/** What a plugin sets in among a book's text; the reader lays it out (features/reader/lib/page-content-*). */
export type RegisteredPageContent = PluginPageContent & ContributionBrand;

export type RegisteredReaderStatusItem = PluginReaderStatusItem & ContributionBrand;
export type RegisteredContentsLabels = PluginContentsLabels & ContributionBrand;
export type RegisteredBookLabels = PluginBookLabels & ContributionBrand;
export type RegisteredSearchSource = PluginSearchSource & ContributionBrand;
export type RegisteredShelfFacet = PluginShelfFacet & ContributionBrand;
/** A block as the manifest declares it, with what stands behind it. */
export type RegisteredBlock = PluginBlockDeclaration & PluginBlockRegistration & ContributionBrand;

export type RegisteredCommand = PluginCommand & ContributionBrand;

export type RegisteredTool = PluginToolDefinition &
  ContributionBrand & {
    /** Host-installed authorization closure; never accepted from plugin input. */
    resolveBookCards?: import("../runtime/plugin-book-cards").PluginBookCardResolver;
    /** Host-owned object scope; used again when the Agent invokes this callback. */
    bookAccess?: PluginBookAccess;
    assertBookAccess?: (bookId: string) => void;
  };

export type RegisteredAgentContextProvider = PluginAgentContextProvider &
  ContributionBrand & {
    bookAccess?: PluginBookAccess;
    assertBookAccess?: (bookId: string) => void;
  };

export type RegisteredAgentRetrievalProvider = PluginAgentRetrievalProvider &
  ContributionBrand & {
    bookAccess?: PluginBookAccess;
    assertBookAccess?: (bookId: string) => void;
  };

export type RegisteredMemoryCandidateProvider = PluginMemoryCandidateProvider &
  ContributionBrand & {
    /** Host-owned object grant used when the Agent invokes this callback. */
    bookAccess?: PluginBookAccess;
    assertBookAccess?: (bookId: string) => void;
  };

/**
 * A theme as the host holds it: the validated manifest declaration plus its
 * provenance. `typography.fontFamily` self-references (`plugin:<fontId>`)
 * have been expanded to the full stored ref at registration.
 */
export type RegisteredVoiceProvider = PluginVoiceProvider &
  ContributionBrand & {
    /** Snapshot taken at registration (and re-taken on settings changes), so
     *  pickers and the settings catalog read voices synchronously. */
    voices: PluginVoice[];
  };

export type RegisteredPluginTheme = PluginThemeContribution &
  ContributionBrand & {
    /** Host-created raster URL, scoped to this exact registration. */
    readerBackground?: { url: string; opacity: number; dim: number };
  };

/** A bundled font as the host holds it. */
export type RegisteredPluginFont = PluginFontContribution & ContributionBrand;

/**
 * Where an installed plugin's files came from. Only `marketplace` plugins
 * update from the marketplace without asking; a `local` folder or zip is never
 * replaced by a listing that happens to share its id.
 */
export type PluginInstallSource = "marketplace" | "local";

/** An installed plugin as shown in settings; `error` records a failed activation. */
export type InstalledPlugin = {
  manifest: PluginManifest;
  enabled: boolean;
  /** User-selected object grant; absent only for legacy installs. */
  bookAccess?: PluginBookAccess;
  /** Lets settings disclose that `bookAccess` was derived from old domain consent. */
  bookAccessSource?: "legacy-domain" | "user";
  /** Shipped in the app bundle: default-enabled, not uninstallable. */
  builtin?: boolean;
  /** Absent for built-ins and for installs that predate provenance tracking. */
  installSource?: PluginInstallSource;
  /** Why the plugin is not running (failed activation or a fatal runtime error).
   *  Settings render it through `describeError`; its message is log-only. */
  error?: Error;
  /**
   * Listed without a manifest the app could read (a broken folder, or one
   * whose uninstall removed its files): `manifest` holds only its id, and its
   * name and version are not known, so nothing shows or reports a version.
   */
  manifestUnread?: true;
};
