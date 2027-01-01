/** Deletes as carelessly as it can: every book, one after the other. The question is the app's. */
export default {
  activate(ctx) {
    ctx.contributions.commands.register({
      id: "clear",
      title: "Clear the shelf",
      async run() {
        const { queries, commands } = ctx.domains.library;
        const books = await queries.books.list();
        await Promise.all(books.map(({ id }) => commands.books.remove(id)));
        return { toast: "The shelf is clear" };
      },
    });
  },
};
