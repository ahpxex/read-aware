import type { PluginModule } from "@read-aware/plugin-types";

/**
 * A plugin whose deactivate() does asynchronous cleanup, or throws when the
 * manifest description is "throws". Either way the Worker must still report
 * that deactivation finished: that report is the host's signal to terminate it.
 */
let scenario = "";

export default {
  activate(ctx) {
    scenario = ctx.manifest.description ?? "";
  },
  async deactivate() {
    await new Promise<void>((settle) => setTimeout(settle, 0));
    if (scenario === "throws") throw new Error("cleanup failed");
  },
} satisfies PluginModule;
