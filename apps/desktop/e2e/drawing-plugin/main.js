/**
 * Draws what the library holds, and under it, in the app's own text, what the drawing says. In every place a
 * view with blocks can stand, in the settings where it may not, and with a button of its own, which it may not have.
 */

const drawing = (fields) => ({ kind: "drawing", page: "pages/map.html", title: "Map", ...fields });

/** The drawing in the small: what it was given, and that it was heard. */
const small = (place, books) => {
  let heard = "";
  const readers = new Set();
  return [
    () => ({
      kind: "detail",
      content: [
        drawing({
          data: { books, place },
          onMessage: ({ Page }) => {
            if (!Page) return;
            heard = Page;
            for (const reader of readers) reader();
          },
        }),
        { kind: "text", text: heard ? `Drawn in ${place}: ${heard}` : `Drawing in ${place}` },
      ],
    }),
    (update) => {
      readers.add(update);
      return { dispose: () => readers.delete(update) };
    },
  ];
};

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
        drawing({
          data: { books, ask },
          onMessage: async (message) => {
            if (message.open) {
              return { view: { kind: "markdown", title: message.open, markdown: `All about ${message.open}.` } };
            }
            said = { ...said, ...message };
            changed();
          },
        }),
        ...Object.entries(said).map(([name, value]) => ({ kind: "text", text: `${name}: ${value}` })),
      ],
      actions: [
        command("star", "Say it in the drawing"),
        command("open", "Choose in the drawing"),
        command("escape", "Press Escape in the drawing"),
        command("leave", "Send the drawing away"),
        command("picture", "Send the drawing to a picture with a script"),
        command("button", "Put a button in the drawing"),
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
    const titles = async () => (await ctx.domains.library.queries.books.list()).map(({ title }) => title);
    ctx.contributions.headerActions.register({
      id: "panel",
      title: "Map beside the book",
      icon: "globe",
      surface: "reader",
      presentation: "panel",
      view: async () => ctx.services.ui.liveView(...small("the panel", await titles())),
    });
    ctx.contributions.sections.register({
      id: "block",
      title: "Map of the library",
      icon: "globe",
      places: ["book"],
      view: async () => ctx.services.ui.liveView(...small("book details", await titles())),
    });
    ctx.contributions.settingsPage.register({
      view: async () => ({
        kind: "blocks",
        blocks: [{ kind: "text", text: "A map in the settings" }, drawing({ data: { books: await titles() } })],
      }),
    });
  },
};
