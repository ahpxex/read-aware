import { DOMAIN_CATALOG, DOMAIN_PERMISSIONS, type DomainPermission } from "./domains";

/** Host-owned extension points. A null permission means every plugin may use it. */
export const CONTRIBUTION_CATALOG = {
  uriHandlers: { version: "1.0.0", permission: null },
  selectionActions: { version: "1.5.0", permission: null },
  headerActions: { version: "1.3.0", permission: null },
  contextActions: { version: "1.1.0", permission: null },
  composerActions: { version: "1.0.0", permission: null },
  commands: { version: "1.1.0", permission: null },
  settingsOptions: { version: "1.0.0", permission: null },
  settingsPage: { version: "1.0.0", permission: null },
  voiceProviders: { version: "1.0.0", permission: null },
  contentProviders: { version: "1.0.0", permission: null },
  readerModes: { version: "1.1.0", permission: "reader:modes" },
  pageContents: { version: "1.0.0", permission: "reader:page" },
  readerStatus: { version: "1.0.0", permission: "reader:page" },
  contentsLabels: { version: "1.0.0", permission: "reader:page" },
  bookLabels: { version: "1.0.0", permission: null },
  shelfFacets: { version: "1.0.0", permission: null },
  sections: { version: "1.0.0", permission: null },
  searchSources: { version: "1.0.0", permission: "library:read" },
  agentTools: { version: "1.3.0", permission: "agent:tools" },
  agentContextProviders: { version: "1.1.0", permission: "agent:context" },
  agentRetrievalProviders: { version: "1.0.0", permission: "agent:retrieval" },
  memoryCandidateProviders: { version: "1.1.0", permission: "agent:memory" },
  themes: { version: "1.2.0", permission: "ui:themes" },
  fonts: { version: "1.0.0", permission: "ui:themes" },
  syncTransports: { version: "2.1.0", permission: "sync:transport" },
  metadataProviders: { version: "1.1.0", permission: "library:metadata" },
} as const;

export type ContributionId = keyof typeof CONTRIBUTION_CATALOG;
export type ContributionPermission = Exclude<(typeof CONTRIBUTION_CATALOG)[ContributionId]["permission"], null>;

/** Bounded host facilities. Core local services need no additional consent. */
export const HOST_SERVICE_CATALOG = {
  storage: { version: "2.7.0", permission: null },
  secrets: { version: "1.0.0", permission: null },
  ui: { version: "1.21.0", permission: null },
  schedules: { version: "2.1.0", permission: null },
  jobs: { version: "1.1.0", permission: null },
  changes: { version: "1.1.0", permission: null },
  transactions: { version: "1.0.0", permission: null },
  session: { version: "2.19.0", permission: null },
  plugins: { version: "1.10.0", permission: null },
  maintenance: { version: "1.7.0", permission: null },
  diagnostics: { version: "1.2.0", permission: "service:diagnostics" },
  logging: { version: "1.0.0", permission: null },
  resources: { version: "1.8.0", permission: null },
  sync: { version: "1.2.0", permission: "service:sync" },
  network: { version: "2.3.0", permission: "service:network" },
  llm: { version: "1.8.0", permission: "service:llm" },
  clipboard: { version: "1.1.0", permission: "service:clipboard" },
  notifications: { version: "1.0.0", permission: "service:notifications" },
  folders: { version: "1.0.0", permission: "service:folders" },
  /** Built-in plugins only (rejected at activation otherwise): the provider of
   * this device's reminder delivery, which also manages every reminder. */
  reminderDelivery: { version: "1.0.0", permission: "reminders:manage" },
} as const;

export type HostServiceId = keyof typeof HOST_SERVICE_CATALOG;
export type HostServicePermission = Exclude<(typeof HOST_SERVICE_CATALOG)[HostServiceId]["permission"], null>;

/** Host-rendered declaration grammars, versioned apart from executable APIs. */
export const DECLARATIVE_SCHEMA_CATALOG = {
  views: { version: "1.17.0" },
  settings: { version: "1.1.0" },
  themes: { version: "1.0.0" },
} as const;

export type DeclarativeSchemaId = keyof typeof DECLARATIVE_SCHEMA_CATALOG;

/** The complete host catalog. Actor views filter this without copying versions. */
export const HOST_CAPABILITY_CATALOG = {
  domains: DOMAIN_CATALOG,
  contributions: CONTRIBUTION_CATALOG,
  services: HOST_SERVICE_CATALOG,
  schemas: DECLARATIVE_SCHEMA_CATALOG,
} as const;

/** Consent for kinds of view that are the plugin's own and not drawn by the app. */
export const VIEW_PERMISSIONS = ["ui:webviews"] as const;

export type PluginPermission =
  (typeof VIEW_PERMISSIONS)[number] | DomainPermission | ContributionPermission | HostServicePermission;

function declaredPermissions<TCatalog extends Record<string, { permission: string | null }>>(
  catalog: TCatalog,
): Array<Exclude<TCatalog[keyof TCatalog]["permission"], null>> {
  return [
    ...new Set(Object.values(catalog).flatMap((entry) => (entry.permission === null ? [] : [entry.permission]))),
  ] as Array<Exclude<TCatalog[keyof TCatalog]["permission"], null>>;
}

/** The manifest vocabulary, wholly derived from the capability families and the views.
 * A contribution may ask for a domain's own permission (search sources ask for
 * `library:read`), so each is listed once. */
export const PLUGIN_PERMISSIONS: readonly PluginPermission[] = [
  ...new Set<PluginPermission>([
    ...DOMAIN_PERMISSIONS,
    ...declaredPermissions(CONTRIBUTION_CATALOG),
    ...declaredPermissions(HOST_SERVICE_CATALOG),
    ...VIEW_PERMISSIONS,
  ]),
];

/** Permissions only bundled first-party plugins may hold: activation rejects
 * any other plugin declaring one, and the public plugin contract
 * (scripts/sync-plugin-dts.ts) leaves them and what they unlock out. */
export const BUILTIN_ONLY_PERMISSIONS = [
  "reader:modes",
  "reminders:manage",
] as const satisfies readonly PluginPermission[];

export function isBuiltinOnlyPermission(permission: string): boolean {
  return (BUILTIN_ONLY_PERMISSIONS as readonly string[]).includes(permission);
}

export function permissionForContribution(id: ContributionId): ContributionPermission | null {
  return CONTRIBUTION_CATALOG[id].permission;
}

export function permissionForHostService(id: HostServiceId): HostServicePermission | null {
  return HOST_SERVICE_CATALOG[id].permission;
}

export function canUseContribution(id: ContributionId, permissions: ReadonlySet<string>): boolean {
  const permission = permissionForContribution(id);
  return permission === null || permissions.has(permission);
}

export function canUseHostService(id: HostServiceId, permissions: ReadonlySet<string>): boolean {
  const permission = permissionForHostService(id);
  return permission === null || permissions.has(permission);
}
