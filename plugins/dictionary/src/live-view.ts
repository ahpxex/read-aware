import type { PluginView, PluginViewContent } from "@read-aware/plugin-types";
import type { DictionaryContext } from "./types";

/**
 * Keeps an open view up with something still being written. `render` gives the
 * latest snapshot; `changed` sends it to whoever is looking, one update at a
 * time, so a fast writer never queues more than the state it has reached.
 */
export function liveView(ctx: DictionaryContext, render: () => PluginViewContent) {
  const watchers = new Set<() => void>();
  const live: NonNullable<PluginView["live"]> = {
    subscribe(channel) {
      let revision = 0;
      let active = true;
      let sending = false;
      let stale = false;
      const publish = async () => {
        if (sending) {
          stale = true;
          return;
        }
        sending = true;
        try {
          do {
            stale = false;
            const receipt = await ctx.services.ui.publishView(channel, { revision: ++revision, view: render() });
            if (receipt.status !== "applied") active = false;
          } while (stale && active);
        } catch (error) {
          active = false;
          console.warn("Dictionary: updating the view failed", error);
        } finally {
          sending = false;
        }
      };
      const watcher = () => {
        // publish() catches and logs its own failures.
        if (active) void publish();
      };
      watchers.add(watcher);
      // Each subscription starts with the current snapshot.
      watcher();
      return {
        dispose() {
          active = false;
          watchers.delete(watcher);
        },
      };
    },
  };
  return {
    live,
    changed() {
      for (const watcher of [...watchers]) watcher();
    },
    /** Whether the view is open and in front. */
    watched: () => watchers.size > 0,
  };
}
