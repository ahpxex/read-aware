import type { PluginModule } from "@read-aware/plugin-types";

/** Opens a view that shows how many books were starred. */
export default {
  activate(ctx) {
    let starred = 0;
    ctx.contributions.commands.register({
      id: "open",
      title: "Open",
      run: async () => ({
        view: await ctx.services.ui.liveView(
          () => ({ kind: "markdown", markdown: String(starred) }),
          (changed) =>
            ctx.domains.library!.events.subscribe("book.starred", (event) => {
              starred++;
              return changed(event);
            }),
        ),
      }),
    });
  },
} satisfies PluginModule;
