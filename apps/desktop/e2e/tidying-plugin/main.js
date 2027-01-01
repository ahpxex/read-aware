/** When a book is imported, asks the reader's model what its name leaves out or adds, and corrects its details. */

const ANSWER = {
  type: "object",
  properties: {
    title: { type: "string" },
    author: { type: "string" },
    publisher: { type: "string" },
    published: { type: "string" },
    subtitle: { type: "string" },
  },
  required: ["title", "author"],
};

export default {
  activate(ctx) {
    ctx.domains.library.events.subscribe(
      "book.imported",
      async (event) => {
        // What follows from the event by itself is written in its name, so that it cannot set itself off again.
        const { domains, services } = ctx.withEvent(event);
        const { bookId, fileName } = event.payload;
        const book = await domains.library.queries.books.get(bookId);
        const { title, author, ...fields } = await services.llm.ask({
          system: "You correct the details of a book. Drop what does not belong to its name.",
          prompt: JSON.stringify({ title: book.title, author: book.author, fileName }),
          schema: ANSWER,
        });
        await domains.library.commands.books.editMetadata(bookId, { title, author });
        await domains.library.commands.books.editFields(bookId, { fields });
      },
      { ignoreSelf: true, ruleId: "tidy-imported" },
    );
  },
};
