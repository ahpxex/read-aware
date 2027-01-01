import type { PluginContext } from "@/features/plugins/lib/plugin-types";
import type { PluginActorKit } from "./kit";

/** The settings domain as seen by one actor: queries, commands and tracked change events. */
export function settingsDomainFacet(kit: PluginActorKit): PluginContext["domains"]["settings"] {
  const { selfOrigin, lifecycle, settingsDomain, track, deliverSettingsEvent } = kit;
  return {
    queries: {
      snapshot: async (query) => {
        lifecycle.signal.throwIfAborted();
        const result = await settingsDomain.queries.snapshot(query);
        lifecycle.signal.throwIfAborted();
        return result;
      },
      observe: (query, handler) => track(() => ({ dispose: settingsDomain.queries.observe(query, handler) })),
      discover: async (query) => {
        lifecycle.signal.throwIfAborted();
        const result = await settingsDomain.queries.discover(query);
        lifecycle.signal.throwIfAborted();
        return result;
      },
      options: async (query) => {
        // A plugin-owned list can invoke a provider, unlike static catalog reads.
        if (typeof query?.path === "string" && query.path.startsWith("plugins."))
          lifecycle.assertActive("settings.options");
        return lifecycle.read("settings.options", (signal) => settingsDomain.queries.options(query, signal));
      },
      read: async (path, target) => {
        lifecycle.signal.throwIfAborted();
        const result = await settingsDomain.queries.read(path, target);
        lifecycle.signal.throwIfAborted();
        return result;
      },
    },
    commands: {
      update: (changes) => {
        lifecycle.assertActive("domains.settings.commands.update");
        return settingsDomain.commands.update(changes, lifecycle.signal);
      },
    },
    events: {
      subscribe: (handler, options) =>
        track(() => ({
          dispose: settingsDomain.events.subscribe((event) => {
            if (options?.ignoreSelf && event.origin === selfOrigin) return;
            deliverSettingsEvent(handler, event);
          }),
        })),
    },
  };
}
