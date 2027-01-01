import { expect, test } from "bun:test";
import { createInMemoryDeps } from "../testing/fixtures";
import { buildBookMetadataTools } from "./book-metadata-tools";
import { buildShelfTools } from "./shelf-tools";
import { buildThreadTools } from "./library-tools";

const GLOBAL = { kind: "global", threadId: "metadata-test" } as const;
const json = (result: { content: Array<{ type: string; text?: string }> }) =>
  JSON.parse((result.content[0] as { text: string }).text) as Record<string, unknown>;
const tool = (tools: ReturnType<typeof buildBookMetadataTools>, name: string) =>
  tools.find((entry) => entry.name === name)!;

function shelf() {
  return createInMemoryDeps({
    books: [
      { id: "dune", title: "Dune", author: "Frank Herbert" },
      { id: "emma", title: "Emma", author: "Jane Austen", tags: ["Classics"] },
    ],
    bookMetadata: {
      dune: {
        publisher: "Chilton",
        identifiers: [
          { scheme: "uuid", value: "abc" },
          { scheme: "isbn", value: "9780441172719" },
        ],
      },
    },
    metadataProviders: [
      {
        providerId: "douban",
        name: "Douban",
        fields: ["douban.rating"],
        automatic: false,
        results: { dune: { "douban.rating": 8.6, description: "Spice." } },
      },
    ],
  });
}

test("edits are the user's values; the ISBN replaces only the ISBN; reset returns to the file", async () => {
  const { deps } = shelf();
  const edit = tool(buildBookMetadataTools(GLOBAL, deps), "edit_book_metadata");
  const edited = json(
    await edit.execute("edit", {
      bookId: "dune",
      fields: {
        series: "Dune Chronicles",
        seriesIndex: 1,
        publisher: "Ace",
        isbn: "0-441-17271-7",
        authors: ["Frank Herbert"],
      },
    }),
  );
  expect(edited).toMatchObject({
    bookId: "dune",
    fields: {
      series: "Dune Chronicles",
      seriesIndex: 1,
      publisher: "Ace",
      identifiers: [
        { scheme: "uuid", value: "abc" },
        { scheme: "isbn", value: "0441172717" },
      ],
    },
    sources: { series: "user", publisher: "user", identifiers: "user" },
    alternatives: { publisher: [{ source: "file", value: "Chilton" }] },
  });
  const reset = json(await edit.execute("reset", { bookId: "dune", resetFields: ["publisher", "isbn"] }));
  expect(reset.fields).toMatchObject({
    publisher: "Chilton",
    identifiers: [{ scheme: "uuid" }, { scheme: "isbn", value: "9780441172719" }],
  });
  await expect(edit.execute("nothing", { bookId: "dune" })).rejects.toMatchObject({ code: "library/invalid-metadata" });
  await expect(edit.execute("bad", { bookId: "dune", fields: { published: "spring 1965" } })).rejects.toMatchObject({
    code: "library/invalid-metadata",
  });
});

test("tagging names its books, keeps existing spellings, and writes nothing for an unknown book", async () => {
  const { deps, stores } = shelf();
  const tools = buildBookMetadataTools(GLOBAL, deps);
  const result = json(
    await tool(tools, "tag_books").execute("tag", { bookIds: ["dune", "emma"], add: ["classics", "To read"] }),
  );
  expect(result).toEqual({
    books: [
      { bookId: "dune", tags: ["Classics", "To read"] },
      { bookId: "emma", tags: ["Classics", "To read"] },
    ],
  });
  await expect(
    tool(tools, "tag_books").execute("unknown", { bookIds: ["dune", "ghost"], add: ["x"] }),
  ).rejects.toMatchObject({
    code: "library/book-not-found",
  });
  expect(stores.books[0]!.tags).toEqual(["Classics", "To read"]);
  const listed = json(await tool(tools, "manage_tags").execute("list", { action: "list" }));
  expect(listed.tags).toEqual([
    { name: "Classics", bookCount: 2 },
    { name: "To read", bookCount: 2 },
  ]);
  const merged = json(
    await tool(tools, "manage_tags").execute("rename", { action: "rename", name: "to read", to: "classics" }),
  );
  // Merged under the spelling the rename gave, as the projector does.
  expect(merged.tags).toEqual([{ name: "classics", bookCount: 2 }]);
  // A book thread tags its own book only.
  const bookTools = buildBookMetadataTools({ kind: "book", bookId: "emma" }, deps);
  expect(bookTools.some((entry) => entry.name === "manage_tags")).toBe(false);
  json(await tool(bookTools, "tag_books").execute("own", { remove: ["CLASSICS"] }));
  expect(stores.books[1]!.tags).toEqual([]);
});

test("lookups list the providers, record each book's result and report failures per book", async () => {
  const { deps } = shelf();
  const lookUp = tool(buildBookMetadataTools(GLOBAL, deps), "look_up_book_metadata");
  expect(json(await lookUp.execute("list", {}))).toEqual({
    providers: [{ providerId: "douban", name: "Douban", fields: ["douban.rating"], automatic: false }],
  });
  expect(json(await lookUp.execute("run", { bookIds: ["dune", "ghost"] }))).toEqual({
    providerId: "douban",
    results: [
      { bookId: "dune", found: 2 },
      { bookId: "ghost", errorCode: "library/book-not-found" },
    ],
  });
  // The overview shows provider values with their source; the file's publisher needs none.
  const overview = buildThreadTools(GLOBAL, deps).find((entry) => entry.name === "get_book_overview")!;
  expect(json(await overview.execute("overview", { bookId: "dune" })).metadata).toMatchObject({
    fields: { publisher: "Chilton", "douban.rating": 8.6, description: "Spice." },
    sources: { "douban.rating": "plugin:douban", description: "plugin:douban" },
  });
  await expect(lookUp.execute("unknown", { providerId: "goodreads", bookIds: ["dune"] })).rejects.toMatchObject({
    code: "plugin/service-unavailable",
  });
});

test("ratings go through update_book, for one book or several, and list_books filters by tag and rating", async () => {
  const { deps } = shelf();
  const update = buildShelfTools(GLOBAL, deps).find((entry) => entry.name === "update_book")!;
  expect(json(await update.execute("rate", { bookId: "dune", rating: 4.5 }))).toMatchObject({
    updated: true,
    rating: 4.5,
  });
  expect(json(await update.execute("rate-many", { bookIds: ["dune", "emma"], rating: 3 }))).toMatchObject({
    updated: 2,
    books: [
      { bookId: "dune", rating: 3 },
      { bookId: "emma", rating: 3 },
    ],
  });
  expect(json(await update.execute("clear", { bookId: "emma", rating: null }))).toMatchObject({ rating: null });
  const list = buildThreadTools(GLOBAL, deps).find((entry) => entry.name === "list_books")!;
  const rated = json(await list.execute("rated", { minRating: 3, sort: "rating" })) as { books: Array<{ id: string }> };
  expect(rated.books.map((book) => book.id)).toEqual(["dune"]);
  const tagged = json(await list.execute("tagged", { tag: "CLASSICS" })) as { books: Array<{ id: string }> };
  expect(tagged.books.map((book) => book.id)).toEqual(["emma"]);
});

test("renaming or removing a tag no book carries says so instead of calling it done", async () => {
  const manageTags = tool(buildBookMetadataTools(GLOBAL, shelf().deps), "manage_tags");
  for (const change of [
    { action: "remove", name: "Ghost" },
    { action: "rename", name: "Ghost", to: "Spirit" },
  ])
    await expect(manageTags.execute("missing", change)).rejects.toMatchObject({ code: "library/invalid-tag" });
});
