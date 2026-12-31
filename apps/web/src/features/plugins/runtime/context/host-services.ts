import { bookServiceStorage, denyUnscopedServiceData } from "../plugin-service-storage";
import { inferenceHistoryStorage } from "../plugin-inference-history-storage";
import { resourceModelImage } from "@/services/model-image";
import { fetch as corsFreeFetch } from "@tauri-apps/plugin-http";
import { withOriginRoutes } from "@/platform/origin-routes";
import { createPluginNetworkService } from "../plugin-network";
import { createPluginFolders } from "../plugin-folders";
import { createPluginNotifications } from "../plugin-notifications";
import { createPluginReminderDelivery } from "../plugin-reminder-delivery";
import { pluginDisplayName } from "@/i18n/plugin-text";
import { pluginOperationSignal } from "../plugin-call-options";
import { canUseHostService } from "@read-aware/core";
import { hostIO } from "@/services/host-io";
import { checkOperationAvailability } from "@/services/operation-availability";
import { hostSync } from "@/services/sync";
import { getAIConfig, getPluginModel, resolveAgentRuntime } from "@/features/ai/runtime";
import { createPluginLlm } from "../plugin-llm";
import type { PluginContext } from "@/features/plugins/lib/plugin-types";
import type { PluginActorKit } from "./kit";

/** Permission-gated host services, and the data limits of a book-scoped service invocation. */
export function installHostServices(kit: PluginActorKit, ctx: PluginContext): void {
  const {
    manifest,
    serviceInvocation,
    permissions,
    selfOrigin,
    lifecycle,
    objectAccess,
    resources,
    lazy,
    operationActor,
    track,
  } = kit;
  if (canUseHostService("sync", permissions)) {
    ctx.services.sync = {
      snapshot: async () => {
        lifecycle.assertActive("services.sync.snapshot");
        return hostSync.snapshot();
      },
      backlog: () => {
        lifecycle.assertActive("services.sync.backlog");
        return hostSync.backlog(lifecycle.signal);
      },
      account: () => {
        lifecycle.assertActive("services.sync.account");
        return hostSync.account(lifecycle.signal);
      },
      requestSync: () => {
        lifecycle.assertActive("services.sync.requestSync");
        return hostSync.requestSync(lifecycle.signal, operationActor);
      },
      openSettings: () => {
        lifecycle.assertActive("services.sync.openSettings");
        return hostSync.openSettings(lifecycle.signal, operationActor);
      },
      connectionOptions: async () => {
        lifecycle.assertActive("services.sync.connectionOptions");
        return hostSync.connectionOptions();
      },
      requestFlow: (request, options) => {
        lifecycle.assertActive("services.sync.requestFlow");
        const signal = pluginOperationSignal(lifecycle.signal, options);
        return lifecycle.read(
          "services.sync.requestFlow",
          () => hostSync.requestFlow(request, signal, operationActor),
          signal,
        );
      },
      observe: (handler) => track(() => ({ dispose: hostSync.observe(handler, operationActor) })),
    };
  }

  if (canUseHostService("notifications", permissions)) {
    ctx.services.notifications = createPluginNotifications(
      manifest.id,
      () => pluginDisplayName(manifest),
      lifecycle,
      objectAccess,
    );
  }

  if (canUseHostService("folders", permissions)) {
    ctx.services.folders = createPluginFolders(
      manifest.id,
      () => pluginDisplayName(manifest),
      lifecycle,
      resources,
      track,
      operationActor,
    );
  }

  if (canUseHostService("reminderDelivery", permissions)) {
    ctx.services.reminderDelivery = createPluginReminderDelivery(lifecycle, track, operationActor);
  }

  if (canUseHostService("network", permissions)) {
    ctx.services.network = lazy.network ??= createPluginNetworkService(
      manifest.networkAccess,
      lifecycle,
      withOriginRoutes(corsFreeFetch),
      selfOrigin,
    );
  }

  if (canUseHostService("llm", permissions)) {
    ctx.services.llm = lazy.llm ??= createPluginLlm(
      manifest.id,
      lifecycle,
      resolveAgentRuntime,
      undefined,
      (id, signal) => resourceModelImage(resources, id, signal),
      inferenceHistoryStorage(manifest.id),
      { check: checkOperationAvailability },
      (choice) => {
        const declared = manifest.modelChoices?.find((entry) => entry.id === choice);
        if (!declared) return undefined;
        const provider = getAIConfig()?.provider;
        const modelId = provider ? getPluginModel(provider, manifest.id, choice) : undefined;
        return { role: declared.role, ...(modelId ? { modelId } : {}) };
      },
    );
  }

  if (canUseHostService("clipboard", permissions)) {
    ctx.services.clipboard = {
      writeImage: (id) => {
        lifecycle.assertActive("services.clipboard.writeImage");
        return resources.copyImage(id, lifecycle.signal);
      },
      writeText: (text) => {
        lifecycle.assertActive("services.clipboard.writeText");
        return hostIO.writeClipboard(text, lifecycle.signal);
      },
    };
  }

  if (canUseHostService("network", permissions)) {
    ctx.services.ui.openExternal = (url) => {
      lifecycle.assertActive("services.ui.openExternal");
      return hostIO.openExternal(url, lifecycle.signal);
    };
  }

  if (serviceInvocation && objectAccess.grant.mode === "book") {
    ctx.services.storage = bookServiceStorage(ctx.services.storage, objectAccess.grant.bookId);
    ctx.services.secrets = {
      get: denyUnscopedServiceData,
      set: denyUnscopedServiceData,
      remove: denyUnscopedServiceData,
    };
    ctx.services.resources.assets = {
      policy: denyUnscopedServiceData,
      list: denyUnscopedServiceData,
      get: denyUnscopedServiceData,
      store: denyUnscopedServiceData,
      open: denyUnscopedServiceData,
      delete: denyUnscopedServiceData,
    };
    // What another plugin asks about one book does not reach the reader's folders.
    if (ctx.services.folders)
      ctx.services.folders = {
        choose: denyUnscopedServiceData,
        list: denyUnscopedServiceData,
        observe: denyUnscopedServiceData,
        entries: denyUnscopedServiceData,
        readText: denyUnscopedServiceData,
        openFile: denyUnscopedServiceData,
        writeText: denyUnscopedServiceData,
        writeResource: denyUnscopedServiceData,
        removeFile: denyUnscopedServiceData,
        moveFile: denyUnscopedServiceData,
        release: denyUnscopedServiceData,
      };
  }
}
