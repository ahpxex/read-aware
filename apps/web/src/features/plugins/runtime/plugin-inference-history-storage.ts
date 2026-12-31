import { withPluginRuntimeDataWrite } from "@/platform/plugin-data-access";
import { pluginDocsGet, pluginDocsPut } from "./plugin-backend";
import type { InferenceHistoryStorage } from "./plugin-inference-history";

export function inferenceHistoryStorage(pluginId: string): InferenceHistoryStorage {
  return {
    key: `plugin-inference:${pluginId}`,
    read: async () => (await pluginDocsGet(pluginId, "_host_inference_history", "recent"))?.json ?? null,
    write: async (value) => {
      // A host collection never syncs, so there is no event to follow.
      await pluginDocsPut(pluginId, "_host_inference_history", "recent", value);
    },
    run: withPluginRuntimeDataWrite,
  };
}
