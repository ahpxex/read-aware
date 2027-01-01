import { observeSnapshot } from "@/domain/snapshot-observation";
import { pluginServices } from "../plugin-services";
import { copyEventCause } from "@/platform/domain-actor";
import { createPluginStoragePolicy } from "../plugin-storage-policy";
import { pluginDurableKV } from "../plugin-durable-kv";
import { publishPluginView } from "@/features/plugins/lib/plugin-view-channels";
import { AppError } from "@read-aware/core";
import { onAppEvent } from "@/platform/app-events";
import { hostIO } from "@/services/host-io";
import { pluginDirectory } from "@/services/plugin-directory";
import { flushLocalKV, localKV } from "@/platform/local-store";
import { hostMaintenance } from "@/services/maintenance";
import { createPluginAssets } from "../plugin-assets";
import { createLiveView } from "../plugin-live-view";
import { deletePluginSecret, getPluginSecret, setPluginSecret } from "@/platform/secret-store";
import { showPluginToast } from "@/features/plugins/lib/plugin-toast";
import { pluginSchedules, registerPluginSchedule } from "../plugin-scheduler";
import type { PluginContext } from "@/features/plugins/lib/plugin-types";
import { requireSecretKey } from "./helpers";
import { createLogger } from "@/platform/logger";
import type { PluginActorKit } from "./kit";
import { sessionServiceFacet } from "./session";

const log = createLogger("plugins");

/** Host services every plugin receives; permission-gated services are added by installHostServices. */
export function servicesFacet(kit: PluginActorKit, self: () => PluginContext): PluginContext["services"] {
  const {
    manifest,
    permissions,
    lifecycle,
    callSignal,
    scopedRead,
    resources,
    logging,
    serviceParticipant,
    operationActor,
    documents,
    transactionCall,
    changes,
    storagePrefix,
    track,
    trackContribution,
  } = kit;
  return {
    storage: {
      policy: createPluginStoragePolicy(manifest.id, lifecycle, manifest.syncedCollections),
      getDurable: pluginDurableKV(lifecycle, storagePrefix),
      get: (key) => {
        const raw = localKV.getItem(storagePrefix + key);
        if (raw == null) return null;
        try {
          return JSON.parse(raw);
        } catch {
          return null;
        }
      },
      set: (key, value) => {
        if (typeof key !== "string" || key === "schedule-state" || key === "schedule-runs")
          throw new AppError("plugin/invalid-input", "Schedule receipts are host-owned");
        return lifecycle.storageWrite("services.storage.set", () =>
          localKV.setItemAsync(storagePrefix + key, JSON.stringify(value ?? null), operationActor),
        );
      },
      remove: (key) => {
        if (typeof key !== "string" || key === "schedule-state" || key === "schedule-runs")
          throw new AppError("plugin/invalid-input", "Schedule receipts are host-owned");
        return lifecycle.storageWrite("services.storage.remove", () =>
          localKV.removeItemAsync(storagePrefix + key, operationActor),
        );
      },
      flush: async () => {
        await lifecycle.drainStorageWrites();
        await flushLocalKV(storagePrefix);
      },
      onChange: (handler) =>
        track(() => ({
          dispose: observeSnapshot(
            () => ({ kind: "changed" as const }),
            (notify) =>
              onAppEvent("plugin-storage-changed", (event) => {
                if (event.pluginId === manifest.id) notify(event);
              }),
            (value, source) => handler(copyEventCause(source, value)),
            (error) => log.error(`storage.onChange handler from "${manifest.id}" failed`, error),
            operationActor,
            false,
          ),
        })),
      ...documents,
    },
    secrets: {
      get: (key) => {
        lifecycle.assertActive("services.secrets.get");
        requireSecretKey(key);
        return getPluginSecret(manifest.id, key);
      },
      set: async (key, value) => {
        lifecycle.assertActive("services.secrets.set");
        requireSecretKey(key);
        await lifecycle.storageWrite("services.secrets.set", () =>
          setPluginSecret(manifest.id, key, String(value), operationActor),
        );
      },
      remove: async (key) => {
        lifecycle.assertActive("services.secrets.remove");
        requireSecretKey(key);
        await lifecycle.storageWrite("services.secrets.remove", () =>
          deletePluginSecret(manifest.id, key, operationActor),
        );
      },
    },
    ui: {
      // The sandbox has its own, beside the plugin's functions; this one serves plugins run without it.
      liveView: createLiveView((event) => (event?.reaction ? self().withEvent(event) : self()).services.ui.publishView),
      publishView: async (channel, update) => {
        lifecycle.assertActive("services.ui.publishView");
        return publishPluginView(lifecycle.signal, channel, update);
      },
      showToast: (message) => {
        lifecycle.assertActive("services.ui.showToast");
        showPluginToast(message, lifecycle.signal);
      },
      exportFile: (file) => {
        lifecycle.assertActive("services.ui.exportFile");
        return hostIO.exportFile(file, lifecycle.signal);
      },
    },
    schedules: {
      defer: (id, input, options) => {
        lifecycle.assertActive("services.schedules.defer");
        return lifecycle.storageWrite("services.schedules.defer", () =>
          pluginSchedules.defer(manifest.id, id, input, callSignal(options), operationActor),
        );
      },
      cancelDeferred: (id, requestId, options) => {
        lifecycle.assertActive("services.schedules.cancelDeferred");
        return lifecycle.storageWrite("services.schedules.cancelDeferred", () =>
          pluginSchedules.cancelDeferred(manifest.id, id, requestId, callSignal(options), operationActor),
        );
      },
      list: async (query = {}) => {
        lifecycle.assertActive("services.schedules.list");
        return pluginSchedules.list({ ...query, pluginId: manifest.id });
      },
      observe: (query, handler) =>
        track(() => ({
          dispose: pluginSchedules.observe({ ...query, pluginId: manifest.id }, handler, operationActor),
        })),
      control: (id, action) => {
        lifecycle.assertActive("services.schedules.control");
        return pluginSchedules.control({ pluginId: manifest.id, id, action }, lifecycle.signal, operationActor);
      },
      bind: (scheduleId, run) => {
        const declaration = manifest.schedules?.find((entry) => entry.id === scheduleId);
        if (!declaration) {
          throw new Error(`schedule "${scheduleId}" is not declared in manifest.schedules`);
        }
        return trackContribution((source) => {
          const registration = registerPluginSchedule(manifest.id, declaration, run, manifest.version, source);
          return {
            dispose: (retirement) => {
              registration.dispose(retirement);
              lifecycle.trackCleanup(pluginSchedules.drainWrites(manifest.id));
            },
          };
        });
      },
    },
    changes: {
      open: (query, options) => transactionCall(() => changes.open(query, callSignal(options))),
      read: (query, cursor, limit, options) =>
        transactionCall(() => changes.read(query, cursor, limit, callSignal(options))),
    },
    plugins: {
      listServices: async (query, options) => {
        callSignal(options).throwIfAborted();
        return pluginServices.list(serviceParticipant(operationActor), query);
      },
      callService: (request, options) =>
        pluginServices.call(serviceParticipant(operationActor), request, callSignal(options)),
      list: async (query) => {
        lifecycle.assertActive("services.plugins.list");
        return pluginDirectory.list(query);
      },
      observe: (query, handler) => track(() => ({ dispose: pluginDirectory.observe(query, handler, operationActor) })),
    },
    logging,
    maintenance: {
      openSettings: (surface) => {
        lifecycle.assertActive("services.maintenance.openSettings");
        return hostMaintenance.openSettings(surface, lifecycle.signal, operationActor);
      },
    },
    resources: {
      pickDirectory: () => {
        lifecycle.assertActive("services.resources.pickDirectory");
        return resources.pickDirectory(lifecycle.signal);
      },
      listDirectory: (id, query) => {
        lifecycle.assertActive("services.resources.listDirectory");
        return resources.listDirectory(id, query, lifecycle.signal);
      },
      openDirectoryFile: (id, path) => {
        lifecycle.assertActive("services.resources.openDirectoryFile");
        return resources.openDirectoryFile(id, path, lifecycle.signal);
      },
      releaseDirectory: (id) => {
        lifecycle.assertActive("services.resources.releaseDirectory");
        return resources.releaseDirectory(id);
      },
      assets: createPluginAssets(manifest.id, lifecycle, resources),
      pick: (options) => {
        lifecycle.assertActive("services.resources.pick");
        return resources.pick(options, lifecycle.signal);
      },
      ...(permissions.has("library:read") || permissions.has("library:write")
        ? {
            openBook: (bookId: string) =>
              scopedRead(bookId, "services.resources.openBook", (signal) => resources.openBook(bookId, signal)),
            openCover: (bookId: string) =>
              scopedRead(bookId, "services.resources.openCover", (signal) => resources.openCover(bookId, signal)),
          }
        : {}),
      create: (options) => {
        lifecycle.assertActive("services.resources.create");
        return resources.create(options, lifecycle.signal);
      },
      read: (id, offset, length) => {
        lifecycle.assertActive("services.resources.read");
        return resources.read(id, offset, length, lifecycle.signal);
      },
      append: (id, offset, data) => {
        lifecycle.assertActive("services.resources.append");
        return resources.append(id, offset, data, lifecycle.signal);
      },
      commit: (id) => {
        lifecycle.assertActive("services.resources.commit");
        return resources.commit(id, lifecycle.signal);
      },
      save: (id, filename) => {
        lifecycle.assertActive("services.resources.save");
        return resources.save(id, filename, lifecycle.signal);
      },
      release: (id) => {
        lifecycle.assertActive("services.resources.release");
        return resources.release(id);
      },
    },
    session: sessionServiceFacet(kit),
  };
}
