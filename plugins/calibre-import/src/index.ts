/**
 * Calibre Import: bring a Calibre library into ReadAware — its books, and the
 * metadata and covers the reader curated in Calibre. The Calibre folder is
 * reached through a read-only directory grant the reader picks; nothing in it
 * is written.
 */
import type { PluginModule } from "@read-aware/plugin-types";
import { createController, type ImportController } from "./controller";
import { localized } from "./strings";
import { importView } from "./views";

let controller: ImportController | null = null;

const plugin: PluginModule = {
  activate(ctx) {
    const current = createController(ctx);
    controller = current;
    ctx.contributions.commands.register({
      id: "import",
      title: localized("command"),
      icon: "books",
      keywords: "calibre import library migrate metadata.db 导入 书库",
      run: async () => ({ view: await importView(ctx, current) }),
    });
    ctx.contributions.settingsPage?.register({ view: () => importView(ctx, current, "page") });
  },
  deactivate() {
    controller?.dispose();
    controller = null;
  },
};

export default plugin;
