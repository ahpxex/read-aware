/** Another layout of the shelf: the books the page shows, year by year, under the month they were added. */
export default {
  activate(ctx) {
    const counted = ctx.locale.startsWith("zh")
      ? (count) => `${count} 本`
      : (count) => `${count} ${count === 1 ? "book" : "books"}`;
    ctx.contributions.blocks.register({
      id: "timeline",
      async view({ books }) {
        const added = new Map(
          (await ctx.domains.library.queries.books.list()).map((book) => [book.id, book.addedAt.slice(0, 7)]),
        );
        const months = Map.groupBy(
          books.filter((id) => added.has(id)),
          (id) => added.get(id),
        );
        const years = Map.groupBy(
          [...months].sort(([a], [b]) => b.localeCompare(a)),
          ([month]) => month.slice(0, 4),
        );
        const name = new Intl.DateTimeFormat(ctx.locale, { month: "long", timeZone: "UTC" });
        return {
          kind: "blocks",
          blocks: [...years].map(([year, its]) => ({
            kind: "group",
            gap: "relaxed",
            blocks: [
              { kind: "text", variant: "heading", text: year },
              ...its.map(([month, ids]) => ({
                kind: "columns",
                cells: [
                  {
                    weight: 0.25,
                    minWidth: "compact",
                    blocks: [
                      {
                        kind: "heading",
                        text: name.format(new Date(`${month}-15T00:00:00Z`)),
                        caption: counted(ids.length),
                      },
                    ],
                  },
                  { weight: 4, minWidth: "wide", blocks: [{ kind: "books", books: ids, size: "small" }] },
                ],
              })),
            ],
          })),
        };
      },
    });
  },
};
