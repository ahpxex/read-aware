/** Pages made from ours: one left as it is, and one with a shelf of starred books over the rest. */
const OURS = [
  { kind: "block", block: "shelf.head" },
  { kind: "block", block: "shelf.wall" },
];

export default {
  activate(ctx) {
    ctx.contributions.blocks.register({ id: "copy", view: () => ({ kind: "blocks", blocks: OURS }) });

    let revision = 0;
    const desk = ctx.contributions.blocks.register({
      id: "desk",
      async view() {
        const starred = (await ctx.domains.library.queries.books.list()).filter((book) => book.starred);
        const [head, wall] = OURS;
        return {
          kind: "blocks",
          blocks: [
            head,
            {
              kind: "section",
              title: "On my desk",
              blocks: starred.length
                ? [{ kind: "books", books: starred.map(({ id }) => id) }]
                : [{ kind: "text", variant: "caption", text: "Star a book and it lies here." }],
            },
            wall,
          ],
        };
      },
    });
    ctx.domains.library.events.observeInvalidation(() =>
      desk.updateState({ revision: ++revision, visible: true, enabled: true }),
    );
  },
};
