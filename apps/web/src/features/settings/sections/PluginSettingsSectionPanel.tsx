/**
 * One installed plugin's page, nested under Plugins and opened from its row
 * there; its pin lists it in the Settings menu as well. Top to bottom: why it is not running (with the fix, when there is
 * one), its own settings while it is enabled — its registered custom page or the
 * declarative form from its manifest — the AI models it lets the user choose, any
 * registered sync transport, the folders the user handed to it, then what it may do and with which books, and
 * uninstalling it. Its settings are one named group among these: by the name it
 * gives them, or as its options. A view its own page pushed has the page to itself.
 */
import { useCallback, useEffect, useMemo, useReducer, useState, useSyncExternalStore } from "react";
import { useAtomValue, useSetAtom } from "jotai";
import { PushPin } from "@phosphor-icons/react";
import { Caption, IconButton, InlineError, Plate, SettingsGroup, Toggle, Tooltip } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";
import { usePluginEnabledToggle } from "../hooks/usePluginEnabledToggle";
import { usePluginSettingsPage } from "../hooks/usePluginSettingsPage";
import { usePluginSettingsPin } from "../hooks/usePluginSettingsPin";
import { onAppEvent } from "@/platform/app-events";
import { isPluginDataUpdating, pluginDataRevision, subscribePluginDataRevision } from "@/platform/plugin-data-access";
import { isTauri } from "@/platform/environment";
import { settingsSectionRequestAtom } from "@/state/ui";
import { listSyncTransports, onSyncTransportsChanged } from "@/platform/sync/transport-registry";
import { PluginViewRenderer } from "@/features/plugins/components/PluginViewRenderer";
import { buildPluginSettingsView } from "@/features/plugins/lib/plugin-settings";
import { libraryBooksAtom } from "@/features/library";
import {
  type InstalledPlugin,
  PluginActivationError,
  pluginDisplayDescription,
  pluginDisplayName,
  useOutdatedPluginUpdates,
} from "@/features/plugins";
import { PluginFacts } from "../components/PluginFacts";
import { SettingsPage } from "../components/SettingsPage";
import { PluginFoldersGroup } from "./PluginFoldersGroup";
import { PluginModelGroup } from "./PluginModelGroup";
import { PluginPermissionsGroup } from "./PluginPermissionsGroup";
import { PluginUninstallGroup } from "./PluginUninstallGroup";
import { TransportSyncGroup } from "./TransportSyncGroup";

export function PluginSettingsSectionPanel({ plugin }: { plugin: InstalledPlugin }) {
  const { manifest, enabled } = plugin;
  const libraryBooks = useAtomValue(libraryBooksAtom);
  const books = useMemo(() => libraryBooks.map(({ id, title }) => ({ id, title })), [libraryBooks]);
  const setSectionRequest = useSetAtom(settingsSectionRequestAtom);
  const updateOffer = useOutdatedPluginUpdates([plugin], books, { enabled: isTauri() });
  const custom = usePluginSettingsPage(manifest.id);
  const [viewDepth, setViewDepth] = useState(1);
  const inPushedView = Boolean(custom.page) && !custom.failed && viewDepth > 1;
  const pin = usePluginSettingsPin(manifest.id);
  const setEnabled = usePluginEnabledToggle();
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
  // The form's saves are admitted only under the data revision it was built
  // with. Activation, an update or an imported backup replaces that revision —
  // a form opened while the app is still starting its plugins sees this —
  // so rebuild under the new one rather than reject every later edit.
  const subscribeDataRevision = useCallback(
    (listener: () => void) => subscribePluginDataRevision(manifest.id, listener),
    [manifest.id],
  );
  const dataRevision = useSyncExternalStore(
    subscribeDataRevision,
    () => pluginDataRevision(manifest.id),
    () => pluginDataRevision(manifest.id),
  );
  // While the plugin's data is being updated — a form opened as the app starts
  // its plugins meets this — the host refuses settings writes, so the form is
  // read-only until the update ends rather than dropping what is typed.
  const updating = useSyncExternalStore(
    subscribeDataRevision,
    () => isPluginDataUpdating(manifest.id),
    () => isPluginDataUpdating(manifest.id),
  );

  // Stable identity per revision: the renderer resets its view stack (and
  // the form reconciles values) exactly when the view object changes.
  const view = useMemo(() => {
    if (!enabled) return null;
    const built = buildPluginSettingsView(manifest);
    return built ? { ...built, title: undefined } : null;
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- both revisions invalidate what the builder reads
  }, [manifest, enabled, revision, dataRevision]);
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
    <SettingsPage
      title={pluginDisplayName(manifest)}
      description={
        <>
          {pluginDisplayDescription(manifest)}
          <PluginFacts plugin={plugin} />
        </>
      }
      actions={
        <>
          {/* Pinning lists this page in the Settings menu as well as under Plugins. */}
          <Tooltip content={pin.pinned ? t("settings.unpinFromRail") : t("settings.pinToRail")} align="end">
            <IconButton
              size="sm"
              label={t("settings.pinToRail")}
              aria-pressed={pin.pinned}
              onClick={pin.toggle}
              className={cn(pin.pinned && "text-fg")}
              icon={<PushPin size={15} weight={pin.pinned ? "fill" : "regular"} aria-hidden="true" />}
            />
          </Tooltip>
          <Toggle
            aria-label={t("settings.enabledLabel", { name: pluginDisplayName(manifest) })}
            checked={enabled}
            onChange={(next) => setEnabled(plugin, next)}
          />
        </>
      }
    >
      {plugin.error && (
        <PluginActivationError
          error={plugin.error}
          update={updateOffer(plugin)}
          onCheckAppUpdate={() => setSectionRequest("about")}
        />
      )}
      {custom.page ? (
        <div className="min-w-0">
          {custom.failed ? (
            <InlineError>{t("viewer.liveFailed")}</InlineError>
          ) : (
            <PluginViewRenderer
              view={custom.view}
              onRequestRefresh={custom.refresh}
              onClose={custom.refresh}
              onDepthChange={setViewDepth}
              viewStateKey={`plugin-settings:${manifest.id}`}
              containerTitle={pluginDisplayName(manifest)}
              scroll="flow"
              surface="plates"
            />
          )}
        </div>
      ) : view ? (
        <PluginViewRenderer
          view={view}
          viewStateKey={`plugin-settings:${manifest.id}`}
          // The settings dialog's own viewport scrolls this panel.
          scroll="flow"
          surface="plates"
          formsLocked={updating}
        />
      ) : (
        // A turned-off plugin registers nothing; its declared form waits for it.
        !enabled &&
        Boolean(manifest.settings?.length) && (
          <SettingsGroup title={t("settings.options")}>
            <Plate.Block>
              <Caption className="text-fg-muted">
                {t("settings.ownSettingsOff", { name: pluginDisplayName(manifest) })}
              </Caption>
            </Plate.Block>
          </SettingsGroup>
        )
      )}
      {!inPushedView && (
        <>
          {Boolean(manifest.modelChoices?.length) && <PluginModelGroup plugin={plugin} />}
          {providesTransport && <TransportSyncGroup pluginId={manifest.id} settingsUpdating={updating} />}
          {manifest.permissions?.includes("service:folders") && (
            <PluginFoldersGroup key={manifest.id} plugin={plugin} />
          )}
          <PluginPermissionsGroup plugin={plugin} books={books} />
          {!plugin.builtin && <PluginUninstallGroup plugin={plugin} />}
        </>
      )}
    </SettingsPage>
  );
}
