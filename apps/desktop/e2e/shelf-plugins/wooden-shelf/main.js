/** A shelf of its own from nothing: none of the app's parts, a picture whose spines can be chosen. */
export default {
  activate(ctx) {
    let revision = 0;
    const block = ctx.contributions.blocks.register({
      id: "case",
      async view() {
        const books = await ctx.domains.library.queries.books.list();
        return {
          kind: "blocks",
          blocks: [
            {
              kind: "drawing",
              page: "pages/case.html",
              title: "Bookcase",
              height: "fill",
              data: {
                books: books.map(({ id, title, author, coverUrl, fileSize, starred }) => ({
                  id,
                  title,
                  author,
                  coverUrl,
                  fileSize,
                  starred,
                })),
              },
              onMessage: async ({ open }) => {
                if (open) await ctx.domains.reading.commands.openBook(open);
              },
            },
          ],
        };
      },
    });
    ctx.domains.library.events.observeInvalidation(() =>
      block.updateState({ revision: ++revision, visible: true, enabled: true }),
    );
  },
};
