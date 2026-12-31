import type { PluginContext, PluginDisposable, PluginReactionEvent } from "@read-aware/plugin-types";
import { stampEventCause, type DomainActor } from "@/platform/domain-actor";
import { PluginEventReactions } from "./plugin-event-reactions";

/** In-realm equivalent of the Worker envelope. Each call revalidates the lease;
 * immutable per-call actors, resources and activation owners stay in the host. */
export function bindPluginEventContext(
  event: PluginReactionEvent | undefined,
  reactions: PluginEventReactions,
  contextForActor: (actor: DomainActor) => PluginContext,
): PluginContext {
  const token = event?.reaction;
  const context = contextForActor(reactions.actor(token));
  const wrap = (namespace: object, path: string): object =>
    Object.fromEntries(
      Object.entries(namespace).map(([key, value]) => {
        const method = `${path}.${key}`;
        if (typeof value === "function")
          return [
            key,
            (...args: unknown[]) =>
              reactions.invoke(token, () => {
                const result = value(...args);
                return method === "services.storage.collection" ? wrap(result, method) : result;
              }),
          ];
        return [key, value && typeof value === "object" ? wrap(value, method) : value];
      }),
    );
  return {
    ...context,
    get locale() {
      return context.locale;
    },
    domains: wrap(context.domains, "domains") as PluginContext["domains"],
    contributions: wrap(context.contributions, "contributions") as PluginContext["contributions"],
    services: wrap(context.services, "services") as PluginContext["services"],
  };
}

/** Applied after authorization/scope filtering, so no token-bearing event can
 * bypass the existing event projection. Observation metadata is separate from
 * the snapshot, preserving its shape and host-private provenance. */
export function attachPluginEventReactions(context: PluginContext, reactions: PluginEventReactions): void {
  for (const [name, domain] of Object.entries(context.domains)) {
    const events = domain?.events as { subscribe?: (...args: any[]) => unknown } | undefined;
    if (!events?.subscribe) continue;
    const subscribe = events.subscribe;
    events.subscribe = (...args: any[]) => {
      const index = name === "settings" ? 0 : 1,
        handler = args[index],
        subscription = {};
      const release = reactions.bindRule(subscription, args[index + 1]?.ruleId);
      args[index] = (event: object) =>
        reactions.deliver(subscription, event, (reaction) => handler({ ...event, reaction }));
      try {
        const registration = subscribe(...args) as PluginDisposable;
        return {
          dispose: () => {
            try {
              registration.dispose();
            } finally {
              release();
            }
          },
        };
      } catch (error) {
        release();
        throw error;
      }
    };
  }
  const bindSchedule = context.services.schedules.bind;
  context.services.schedules.bind = (id, handler) => {
    const subscription = {};
    reactions.bindScheduleRule(subscription, id);
    // Keep the contribution handle identity so reaction-bound retirement reaches
    // the controller with its source; replacement is owned by the controller.
    return bindSchedule(id, (run) =>
      reactions.deliver(subscription, run, (reaction) => {
        if (reaction.status === "ready") stampEventCause(run, reactions.actor(reaction));
        return handler(run, { reaction });
      }),
    );
  };
  const observations: [object | undefined, string, number][] = [
    [context.domains.settings?.queries, "observe", 1],
    [context.domains.annotations?.events, "observe", 1],
    [context.domains.memory?.events, "observe", 1],
    [context.domains.reading?.events, "observeSession", 0],
    [context.domains.reading?.events, "observeEmphasis", 0],
    [context.domains.reading?.events, "observeTime", 1],
    [context.domains.library?.events, "observeInvalidation", 0],
    [context.domains.library?.events, "observeTextTask", 2],
    [context.domains.library?.events, "observeEnrichment", 1],
    [context.domains.library?.events, "observeContentState", 1],
    [context.domains.library?.events, "observeImportTask", 1],
    [context.domains.conversations?.events, "observeInvalidation", 0],
    [context.domains.conversations?.events, "observeRuntime", 0],
    [context.domains.reminders?.events, "observeInvalidation", 0],
    [context.services.storage, "observeDocuments", 1],
    [context.services.storage, "onChange", 0],
    [context.services.schedules, "observe", 1],
    [context.services.maintenance, "observe", 0],
    [context.services.sync, "observe", 0],
    [context.services.folders, "observe", 0],
    [context.services.reminderDelivery, "observe", 0],
    [context.services.session, "observeEnvironment", 0],
    [context.services.ui.window, "observe", 0],
    [context.services.ui.workspace, "observe", 1],
    [context.services.ui.commands, "observe", 0],
    [context.services.ui.reader, "observe", 0],
    [context.services.ui.reader?.image, "observe", 0],
    [context.services.plugins, "observe", 1],
    [context.services.plugins, "observeContributions", 1],
  ];
  for (const [namespace, key, index] of observations) {
    const methods = namespace as Record<string, (...args: any[]) => unknown> | undefined;
    const observe = methods?.[key];
    if (!observe) continue;
    methods![key] = (...args: any[]) => {
      const handler = args[index],
        subscription = {};
      args[index] = (snapshot: object | null, source?: object) =>
        reactions.deliver(subscription, source ?? snapshot!, (reaction) => handler(snapshot, { reaction }));
      if (
        namespace !== context.services.sync &&
        namespace !== context.services.folders &&
        namespace !== context.services.reminderDelivery &&
        namespace !== context.services.maintenance &&
        namespace !== context.services.schedules &&
        namespace !== context.services.plugins &&
        namespace !== context.services.ui.window &&
        namespace !== context.services.ui.workspace &&
        namespace !== context.services.ui.commands &&
        key !== "observeImportTask" &&
        key !== "observeContentState" &&
        key !== "observeEnrichment" &&
        key !== "observeTextTask" &&
        key !== "observeRuntime" &&
        key !== "observeSession" &&
        key !== "observeTime" &&
        key !== "observeEnvironment" &&
        key !== "onChange"
      )
        return observe(...args);
      const release = reactions.bindRule(subscription, args[index + 1]?.ruleId);
      try {
        const registration = observe(...args) as PluginDisposable;
        return {
          dispose: () => {
            try {
              registration.dispose();
            } finally {
              release();
            }
          },
        };
      } catch (error) {
        release();
        throw error;
      }
    };
  }
}
