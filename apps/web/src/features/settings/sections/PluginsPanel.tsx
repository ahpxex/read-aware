/**
 * Settings → Plugins: Installed / Marketplace tabs. The active tab's primary
 * action (install a plugin, refresh registry) sits on the tab strip's
 * trailing edge; both lists are searchable. Arrangement moved to the Menus
 * settings page (docs/plugins/plugin-system.md §7).
 *
 * An installed plugin is one row: its name, a line of description and its
 * permissions, with the on/off toggle beside it. The row opens the plugin's
 * page, which holds everything else — details, its own settings, book
 * access, a failure and its fix, and uninstalling.
 */
import { useState } from "react";
import { open as openFileDialog } from "@/platform/native-dialog";
import { useAtomValue, useSetAtom } from "jotai";
import { CaretDown } from "@phosphor-icons/react";
import {
  Button,
  buttonClassName,
  Caption,
  DropdownMenu,
  InlineError,
  ItemList,
  Tabs,
  Toggle,
  useToast,
} from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { describeError } from "@/i18n/describe-error";
import { isMobileOS, isTauri } from "@/platform/environment";
import { settingsSectionRequestAtom } from "@/state/ui";
import { libraryBooksAtom } from "@/features/library/state/library-store";
import { PluginMarketplace } from "@/features/plugins/components/PluginMarketplace";
import { PluginSearchInput } from "@/features/plugins/components/PluginSearchInput";
import { matchesPluginQuery } from "@/features/plugins/lib/search";
import {
  pluginDescriptionText,
  pluginDisplayDescription,
  pluginDisplayName,
  pluginNameText,
  pluginTextVariants,
} from "@/i18n/plugin-text";
import { permissionNameKey } from "@/features/plugins/lib/plugin-types";
import {
  preparePluginInstall,
  preparePluginZipInstall,
  withPluginInstall,
} from "@/features/plugins/runtime/plugin-host";
import { installedPluginsAtom, requestInstallConsent } from "@/features/plugins/state/plugin-store";
import { createLogger } from "@/platform/logger";
import {
  describePluginInstallFailure,
  requestedMarketplacePluginAtom,
  useInstalledPluginsListing,
} from "@/features/plugins";
import { SettingsPage } from "../components/SettingsPage";
import { useMaintenanceSurface } from "../hooks/useMaintenanceSurface";
import { usePluginEnabledToggle } from "../hooks/usePluginEnabledToggle";

const log = createLogger("plugins");

export function PluginsPanel() {
  const headingRef = useMaintenanceSurface("plugins");
  const { t } = useTranslation(["plugins", "common"]);
  const { toast } = useToast();
  const installed = useAtomValue(installedPluginsAtom);
  const listing = useInstalledPluginsListing();
  const setEnabled = usePluginEnabledToggle();
  const libraryBooks = useAtomValue(libraryBooksAtom);
  const setSectionRequest = useSetAtom(settingsSectionRequestAtom);
  const linkedPlugin = useAtomValue(requestedMarketplacePluginAtom);
  const [activeTab, setActiveTab] = useState(linkedPlugin ? 1 : 0);
  // A link that arrives while the page is open turns to the marketplace too.
  const [shownLink, setShownLink] = useState(linkedPlugin);
  if (linkedPlugin !== shownLink) {
    setShownLink(linkedPlugin);
    if (linkedPlugin) setActiveTab(1);
  }
  const [installedQuery, setInstalledQuery] = useState("");
  const [installing, setInstalling] = useState(false);
  const [marketRefreshToken, setMarketRefreshToken] = useState(0);
  const desktop = isTauri();
  // Installing from a folder is a desktop workflow: the mobile system pickers
  // cannot hand the native side a readable directory, so mobile installs zips.
  const folderInstall = desktop && !isMobileOS();
  const books = libraryBooks.map(({ id, title }) => ({ id, title }));

  /**
   * Picks a plugin from disk, stages it, and installs it once the user
   * consents. A folder is a plugin under development; a zip is a packaged one.
   */
  async function install(source: "folder" | "zip") {
    setInstalling(true);
    try {
      const picked =
        source === "folder"
          ? await openFileDialog({ directory: true, multiple: false })
          : await openFileDialog({
              multiple: false,
              filters: [{ name: "Plugin archive", extensions: ["zip"] }],
            });
      if (typeof picked === "string" && picked) {
        const candidate =
          source === "folder" ? await preparePluginInstall(picked) : await preparePluginZipInstall(picked);
        try {
          // Consent and install are one install of this plugin, so no other view starts one meanwhile.
          await withPluginInstall(candidate.manifest.id, async (claim) => {
            const consent = await requestInstallConsent(candidate.manifest, undefined, books);
            if (!consent.approved) {
              await candidate.discard();
              return;
            }
            const plugin = await candidate.complete(consent.grant, claim);
            toast({
              description: t("settings.installedToast", { name: pluginDisplayName(plugin.manifest) }),
              variant: "success",
            });
          });
        } catch (error) {
          await candidate
            .discard()
            .catch((cleanup) => log.warn("plugin candidate discard failed after install failure", cleanup));
          throw error;
        }
      }
    } catch (error) {
      log.error("plugin install failed", error);
      toast({ description: describePluginInstallFailure(error), variant: "destructive" });
    } finally {
      setInstalling(false);
    }
  }

  const filteredInstalled = installed.filter((plugin) =>
    matchesPluginQuery(
      installedQuery,
      ...pluginTextVariants(pluginNameText(plugin.manifest)),
      plugin.manifest.id,
      ...pluginTextVariants(pluginDescriptionText(plugin.manifest)),
      plugin.manifest.author,
    ),
  );

  const installedTab = (
    <>
      <PluginSearchInput
        value={installedQuery}
        onChange={setInstalledQuery}
        placeholder={t("settings.searchPlaceholder")}
      />

      {listing.failure ? (
        // Unlisted is not empty: say so, never the empty list's hint.
        <ListFailure error={listing.failure} onRetry={listing.retry} />
      ) : installed.length === 0 ? (
        <Caption className="mt-1 block py-4 text-fg-subtle">{t("settings.empty")}</Caption>
      ) : filteredInstalled.length === 0 ? (
        <Caption className="mt-1 block py-4 text-fg-subtle">{t("settings.noMatches")}</Caption>
      ) : (
        <ItemList className="mt-1">
          {filteredInstalled.map((plugin) => {
            const { manifest } = plugin;
            const permissions = manifest.permissions ?? [];
            const meta = [
              plugin.manifestUnread ? null : `v${manifest.version}`,
              plugin.builtin ? t("settings.builtin") : null,
            ].filter(Boolean);
            return (
              <ItemList.Item
                key={manifest.id}
                title={
                  <>
                    {pluginDisplayName(manifest)}
                    <span className="ml-2 text-caption text-fg-subtle">{meta.join(" · ")}</span>
                  </>
                }
                // What it does is the row's text; what it may touch is a smaller, fainter note below.
                wrapSubtitle
                subtitle={
                  <>
                    {manifest.description && (
                      <span className="block text-pretty text-label text-fg-muted">
                        {pluginDisplayDescription(manifest)}
                      </span>
                    )}
                    {plugin.error ? (
                      <span className="mt-1 block text-danger">{t("settings.notRunning")}</span>
                    ) : (
                      <span className="mt-1 block">
                        {permissions.length === 0
                          ? t("settings.noPermissions")
                          : t("settings.permissionsList", {
                              list: permissions
                                .map((permission) => t(permissionNameKey(permission) as never))
                                .join(" · "),
                            })}
                      </span>
                    )}
                  </>
                }
                // The hover fill says the row opens the plugin's page; a
                // chevron beside the toggle would only crowd it.
                disclosure="none"
                onClick={() => setSectionRequest(`plugin:${manifest.id}`)}
                actions={
                  <Toggle
                    aria-label={t("settings.enabledLabel", { name: pluginDisplayName(manifest) })}
                    checked={plugin.enabled}
                    onChange={(enabled) => setEnabled(plugin, enabled)}
                  />
                }
              />
            );
          })}
        </ItemList>
      )}
    </>
  );

  return (
    <SettingsPage headingRef={headingRef} title={t("settings.title")} description={t("settings.trustWarning")}>
      <Tabs
        ariaLabel={t("settings.title")}
        activeIndex={activeTab}
        onActiveIndexChange={setActiveTab}
        trailing={
          activeTab === 0 ? (
            // One install entry. The system picker opens either files or
            // folders, never both, so on desktop it asks which; mobile can
            // only hand over a zip, so it goes straight to that picker.
            folderInstall ? (
              <DropdownMenu
                align="right"
                className="-mr-4"
                disabled={installing}
                trigger={
                  <span className={buttonClassName({ variant: "ghost", size: "sm" })}>
                    {installing ? t("settings.installing") : t("settings.installMenu")}
                    <CaretDown size={12} aria-hidden="true" />
                  </span>
                }
                items={[
                  { label: t("settings.installFromZip"), onClick: () => void install("zip") },
                  { label: t("settings.installFromFolder"), onClick: () => void install("folder") },
                ]}
              />
            ) : (
              <Button
                size="sm"
                variant="ghost"
                className="-mr-4"
                disabled={!desktop || installing}
                onClick={() => void install("zip")}
              >
                {installing ? t("settings.installing") : t("settings.install")}
              </Button>
            )
          ) : (
            <Button
              size="sm"
              variant="ghost"
              className="-mr-4"
              onClick={() => setMarketRefreshToken((token) => token + 1)}
            >
              {t("settings.refresh")}
            </Button>
          )
        }
        items={[
          { label: t("settings.tabInstalled"), content: installedTab },
          {
            label: t("settings.tabMarketplace"),
            content: <PluginMarketplace refreshToken={marketRefreshToken} />,
          },
        ]}
      />
    </SettingsPage>
  );
}

/** The installed plugins could not be listed; a retry is offered when one can work. */
function ListFailure({ error, onRetry }: { error: Error; onRetry: () => void }) {
  const { t } = useTranslation(["plugins", "common"]);
  const failure = describeError(error);
  return (
    <InlineError
      className="mt-1"
      title={t("settings.listFailed")}
      onRetry={failure.retryable ? onRetry : undefined}
      retryLabel={t("common:errorBoundary.retry")}
    >
      {failure.body}
    </InlineError>
  );
}
