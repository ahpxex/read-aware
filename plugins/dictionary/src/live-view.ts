import type { PluginView, PluginViewContent } from "@read-aware/plugin-types";
import type { DictionaryContext } from "./types";

/** A view of something still being written: `render` gives it as it stands, `changed` shows that. */
export function growingView(ctx: DictionaryContext, render: () => PluginViewContent) {
  const watchers = new Set<() => unknown>();
  return {
    view: (): Promise<PluginView> =>
      ctx.services.ui.liveView(render, (changed) => {
        watchers.add(changed);
        return { dispose: () => void watchers.delete(changed) };
      }),
    changed() {
      for (const watcher of watchers) watcher();
    },
    /** Whether the view is open and in front. */
    watched: () => watchers.size > 0,
  };
}
