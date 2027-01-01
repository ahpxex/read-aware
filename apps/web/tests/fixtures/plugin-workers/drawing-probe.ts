import type { PluginBlock, PluginModule, PluginView } from "@read-aware/plugin-types";

/** Draws the people it knows, in a block of the app's pages and, where it may not, on its settings page. */
export default {
  activate(ctx) {
    const people = ["Dmitri"];
    let chosen = "nobody";
    const readers = new Set<() => Promise<void>>();
    const changed = () => {
      for (const reader of readers) void reader();
    };
    const drawing = (): PluginBlock => ({
      kind: "drawing",
      page: "pages/people.html",
      title: "People",
      data: { people: [...people] },
      onMessage: (message) => {
        const { open, more } = message as { open?: string; more?: string };
        if (more) return { view: { kind: "markdown", title: more, markdown: `All about ${more}.` } };
        chosen = open ?? chosen;
        changed();
      },
    });
    const render = (): PluginView => ({
      kind: "detail",
      content: [drawing(), { kind: "text", text: `Chosen in the drawing: ${chosen}` }],
      actions: [
        {
          id: "meet",
          label: "Meet Ivan",
          run: () => {
            people.push("Ivan");
            changed();
          },
        },
      ],
    });
    ctx.contributions.sections.register({
      id: "people",
      title: "People of the book",
      places: ["agent"],
      view: () =>
        ctx.services.ui.liveView(render, (update) => {
          readers.add(update);
          return { dispose: () => void readers.delete(update) };
        }),
    });
    ctx.contributions.settingsPage!.register({
      view: () => ({ kind: "blocks", blocks: [{ kind: "text", text: "Settings of its own" }, drawing()] }),
    });
  },
} satisfies PluginModule;
