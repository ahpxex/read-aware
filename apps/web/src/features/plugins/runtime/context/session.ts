import { pluginServices } from "../plugin-services";
import {
  canUseHostService,
  normalizeOperationAvailability,
  operationAvailability,
  type HostServiceId,
  type OperationAvailabilityQuery,
  type PluginPermission,
} from "@read-aware/core";
import { hostEnvironment } from "@/platform/host-environment";
import { checkOperationAvailability } from "@/services/operation-availability";
import { pluginSchedules } from "../plugin-scheduler";
import type { PluginContext } from "@/features/plugins/lib/plugin-types";
import type { PluginActorKit } from "./kit";

type PluginQuery = ReturnType<typeof normalizeOperationAvailability>;

const SERVICE_OF: Partial<Record<OperationAvailabilityQuery["operation"], HostServiceId>> = {
  "clipboard.writeText": "clipboard",
  "ui.openExternal": "network",
  "sync.now": "sync",
  "sync.requestFlow": "sync",
  "llm.infer": "llm",
};
const PERMISSION_OF: Partial<Record<OperationAvailabilityQuery["operation"], PluginPermission>> = {
  "ui.commands.execute": "library:write",
  "library.text.prepare": "library:write",
  "memory.graph.generate": "memory:write",
  "reading.mode.configure": "reading:write",
  "reading.playback": "reading:write",
};

/** Session queries: whether an operation would be refused now, and the host environment. */
export function sessionServiceFacet(kit: PluginActorKit): PluginContext["services"]["session"] {
  const {
    manifest,
    permissions,
    lifecycle,
    callSignal,
    objectAccess,
    scopedRead,
    resources,
    owners,
    serviceParticipant,
    operationActor,
    track,
    availability,
  } = kit;
  const method = "services.session.operationAvailability";
  const refused = (query: PluginQuery, reason: string, errorCode?: string) =>
    operationAvailability(query, [
      { kind: "permission", state: "unavailable", reason, ...(errorCode ? { errorCode } : {}) },
    ]);

  /** The permission the operation needs and the plugin lacks. */
  const missingPermission = (query: PluginQuery): string | null => {
    const service = SERVICE_OF[query.operation];
    if (service && !canUseHostService(service, permissions)) return `service:${service}-required`;
    const permission = PERMISSION_OF[query.operation];
    if (permission && !permissions.has(permission)) return `${permission}-required`;
    if (query.operation === "memory.graph.generate" && !canUseHostService("llm", permissions))
      return "service:llm-required";
    return null;
  };

  return {
    operationAvailability: async (input, options) => {
      lifecycle.assertActive(method);
      const signal = callSignal(options);
      signal.throwIfAborted();
      const query = normalizeOperationAvailability(input);
      const missing = missingPermission(query);
      if (missing) return refused(query, missing);
      switch (query.operation) {
        case "resources.pickDirectory":
        case "resources.save":
          return lifecycle.read(
            method,
            async () => operationAvailability(query, await resources.conditions(query, signal)),
            signal,
          );
        case "schedules.control":
          if (query.schedule.pluginId !== manifest.id)
            return refused(query, "schedule-owner-required", "plugin/permission-denied");
          return lifecycle.read(
            method,
            async () => operationAvailability(query, pluginSchedules.conditions(query.schedule)),
            signal,
          );
        case "ui.commands.execute": {
          const check = availability.command;
          if (!check) return refused(query, "library:write-required");
          return lifecycle.read(method, () => check(query.command, signal), signal);
        }
        case "plugins.callService":
          return lifecycle.read(
            method,
            async () => pluginServices.inspect(serviceParticipant(operationActor), query.serviceCall),
            signal,
          );
        case "library.text.prepare":
        case "memory.graph.generate":
        case "reading.mode.configure":
        case "reading.playback":
          try {
            objectAccess.assertBook(query.bookId, method);
          } catch {
            return refused(query, "book-scope-required", "plugin/object-access-denied");
          }
          return scopedRead(
            query.bookId,
            method,
            (signal) =>
              checkOperationAvailability(query, signal, {
                textPreparation: owners.textTasks,
                graphTasks: owners.graphTasks,
              }),
            options,
          );
        default:
          return lifecycle.read(method, () => checkOperationAvailability(query, signal), signal);
      }
    },
    environment: async () => {
      lifecycle.assertActive("services.session.environment");
      return hostEnvironment.snapshot();
    },
    observeEnvironment: (handler) => track(() => ({ dispose: hostEnvironment.observe(handler) })),
  };
}
