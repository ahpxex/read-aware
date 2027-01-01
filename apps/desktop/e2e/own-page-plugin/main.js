/** Shows a page of its own with what the library holds, and under it, in the app's own text, what the page says. */

export default {
  activate(ctx) {
    let books = [];
    let ask = null;
    let said = {};
    const readers = new Set();
    const changed = () => {
      for (const reader of readers) reader();
    };
    const command = (id, label) => ({
      id,
      label,
      run: () => {
        ask = { id, turn: (ask?.turn ?? 0) + 1 };
        changed();
      },
    });
    const render = () => ({
      kind: "detail",
      title: "Map of the shelf",
      content: [
        {
          kind: "webview",
          page: "pages/map.html",
          title: "Map",
          data: { books, ask },
          onMessage: async (message) => {
            if (message.open) {
              return { view: { kind: "markdown", title: message.open, markdown: `All about ${message.open}.` } };
            }
            said = { ...said, ...message };
            changed();
          },
        },
        ...Object.entries(said).map(([name, value]) => ({ kind: "text", text: `${name}: ${value}` })),
      ],
      actions: [
        command("star", "Say it in the page"),
        command("open", "Choose in the page"),
        command("escape", "Press Escape in the page"),
        command("leave", "Send the page away"),
        command("picture", "Send the page to a picture with a script"),
      ],
    });
    const view = async () => {
      said = {};
      ask = null;
      books = (await ctx.domains.library.queries.books.list()).map(({ title }) => title);
      return ctx.services.ui.liveView(render, (update) => {
        readers.add(update);
        return { dispose: () => readers.delete(update) };
      });
    };
    for (const [id, title, presentation] of [
      ["page", "Map of the shelf", "page"],
      ["popup", "Map in a window", "popup"],
    ]) {
      ctx.contributions.headerActions.register({ id, title, icon: "globe", surface: "shelf", presentation, view });
    }
  },
};
