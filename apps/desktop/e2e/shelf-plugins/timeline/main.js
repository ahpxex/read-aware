/** Another layout of the shelf: the books the page shows, under the month they were added. */
export default {
  activate(ctx) {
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
        const name = new Intl.DateTimeFormat(ctx.locale, { year: "numeric", month: "long", timeZone: "UTC" });
        return {
          kind: "blocks",
          blocks: [...months]
            .sort(([a], [b]) => b.localeCompare(a))
            .map(([month, ids]) => ({
              kind: "section",
              title: name.format(new Date(`${month}-15T00:00:00Z`)),
              blocks: [{ kind: "books", books: ids }],
            })),
        };
      },
    });
  },
};
