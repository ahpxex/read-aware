/**
 * One plugin's settings page, nested under Plugins: while it is enabled, its
 * registered custom page or the declarative form from its manifest, with any
 * registered sync transport; and the host's book access for it, when that
 * applies (`hasPluginSettingsPage`), whether or not the plugin runs.
 */
import { useEffect, useMemo, useReducer, useSyncExternalStore } from "react";
import { useAtomValue } from "jotai";
import { InlineError } from "@read-aware/ui";
import { useTranslation } from "../../../i18n";
import { usePluginSettingsPage } from "../hooks/usePluginSettingsPage";
import { onAppEvent } from "../../../platform/app-events";
import { listSyncTransports, onSyncTransportsChanged } from "../../../platform/sync/transport-registry";
import { PluginViewRenderer } from "../../plugins/components/PluginViewRenderer";
import { libraryBooksAtom } from "../../library/state/library-store";
import { showsPluginBookAccess } from "../../plugins/lib/plugin-book-access";
import { buildPluginSettingsView } from "../../plugins/lib/plugin-settings";
import type { InstalledPlugin } from "../../plugins/lib/plugin-types";
import { SettingsPage } from "../components/SettingsPage";
import { PluginBookAccessGroup } from "./PluginBookAccessGroup";
import { TransportSyncGroup } from "./TransportSyncGroup";

export function PluginSettingsSectionPanel({
  plugin,
  parent,
}: {
  plugin: InstalledPlugin;
  /** The way back to Plugins; the phone layout's top bar carries it instead. */
  parent?: { label: string; onSelect: () => void };
}) {
  const { manifest, enabled } = plugin;
  const libraryBooks = useAtomValue(libraryBooksAtom);
  const books = useMemo(() => libraryBooks.map(({ id, title }) => ({ id, title })), [libraryBooks]);
  const custom = usePluginSettingsPage(manifest.id);
  const { t } = useTranslation("plugins");
  // Rebuild the settings view when the plugin's storage changes — an agent
  // write or another surface editing the same settings must reach an open
  // form (which then adopts the fresh values for fields without a live
  // draft) instead of being shadowed by a mount-time snapshot.
  const [revision, bumpRevision] = useReducer((count: number) => count + 1, 0);
  useEffect(
    () =>
      onAppEvent("plugin-storage-changed", ({ pluginId }) => {
        if (pluginId === manifest.id) bumpRevision();
      }),
    [manifest.id],
  );

  // Stable identity per revision: the renderer resets its view stack (and
  // the form reconciles values) exactly when the view object changes.
  const view = useMemo(() => {
    if (!enabled) return null;
    const built = buildPluginSettingsView(manifest);
    return built ? { ...built, title: undefined } : null;
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- revision invalidates the storage-backed values the builder reads
  }, [manifest, enabled, revision]);
  // A plugin that provides a sync backend (`sync:transport`) gets its whole
  // sync surface here — connect, status, sync now, disconnect — instead of
  // in Data & Sync. Registry-driven, so the group appears only while the
  // plugin's activation actually registered a transport.
  const providesTransport = useSyncExternalStore(
    onSyncTransportsChanged,
    () => listSyncTransports().some((transport) => transport.pluginId === manifest.id),
    () => false,
  );
  return (
    <SettingsPage title={manifest.name} description={manifest.description} parent={parent}>
      {custom.page ? (
        custom.failed ? (
          <InlineError>{t("viewer.liveFailed")}</InlineError>
        ) : (
          <PluginViewRenderer
            view={custom.view}
            onRequestRefresh={custom.refresh}
            onClose={custom.refresh}
            viewStateKey={`plugin-settings:${manifest.id}`}
            containerTitle={manifest.name}
            scroll="flow"
          />
        )
      ) : (
        view && (
          <PluginViewRenderer
            view={view}
            viewStateKey={`plugin-settings:${manifest.id}`}
            // The settings dialog's own viewport scrolls this panel.
            scroll="flow"
          />
        )
      )}
      {providesTransport && <TransportSyncGroup pluginId={manifest.id} />}
      {showsPluginBookAccess(plugin) && <PluginBookAccessGroup key={manifest.id} plugin={plugin} books={books} />}
    </SettingsPage>
  );
}
