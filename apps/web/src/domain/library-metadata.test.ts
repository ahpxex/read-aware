import { afterEach, beforeEach, expect, test } from "bun:test";
import { changeBookTags, editBooks } from "./library-metadata";

type Row = { id: string; tags?: string[]; rating?: number | null };
type Committed = { type: string; payload: Record<string, unknown> };

let rows: Row[] = [];
let committed: Committed[][] = [];
let calls: string[] = [];
const previous = Object.getOwnPropertyDescriptor(globalThis, "window");

beforeEach(() => {
  rows = [];
  committed = [];
  calls = [];
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke: async (command: string, args: any) => {
          calls.push(command);
          if (command === "local_device_get")
            return { deviceId: "metadata-test", lastHlcWallMs: null, lastHlcCounter: null };
          if (command === "library_get_book") return rows.find((row) => row.id === args.id) ?? null;
          if (command === "library_get_books") return rows.filter((row) => (args.ids as string[]).includes(row.id));
          if (command === "commit_events") {
            const events = (args.events as { type: string; payloadJson?: string; payload?: unknown }[]).map(
              (event) => ({
                type: event.type,
                payload: (event.payloadJson ? JSON.parse(event.payloadJson) : event.payload) as Record<string, unknown>,
              }),
            );
            committed.push(events);
            return { appended: events.length, applied: events.length };
          }
          return undefined;
        },
      },
    },
  });
});

afterEach(() => {
  if (previous) Object.defineProperty(globalThis, "window", previous);
  else Reflect.deleteProperty(globalThis, "window");
});

test("a batch edit writes every book's fields, tags and rating in one commit, and nothing a book already has", async () => {
  rows = [
    { id: "a", tags: ["SF"], rating: 4 },
    { id: "b", tags: [], rating: null },
  ];
  await editBooks(["a", "b"], {
    fields: { series: "Dune", publisher: null },
    reset: ["language"],
    tags: { add: ["sf", "Classics"], remove: ["Unread"] },
    rating: 4,
  });

  expect(calls.filter((command) => command === "library_get_books")).toHaveLength(1);
  expect(committed).toHaveLength(1);
  const events = committed[0]!;
  const forBook = (id: string) => events.filter((event) => event.payload.bookId === id).map((event) => event.type);
  // Book a already carries SF (by key) and is rated 4: only Classics is new to it.
  expect(forBook("a")).toEqual(["book.metadataEdited", "book.tagsChanged"]);
  expect(forBook("b")).toEqual(["book.metadataEdited", "book.tagsChanged", "book.rated"]);
  const aTags = events.find((event) => event.type === "book.tagsChanged" && event.payload.bookId === "a")!;
  expect(aTags.payload).toEqual({ bookId: "a", add: ["Classics"] });
  const bEdit = events.find((event) => event.type === "book.metadataEdited" && event.payload.bookId === "b")!;
  expect(bEdit.payload).toEqual({ bookId: "b", fields: { series: "Dune", publisher: null }, reset: ["language"] });
});

test("a batch edit with one missing book writes nothing", async () => {
  rows = [{ id: "a", tags: [] }];
  await expect(editBooks(["a", "gone"], { tags: { add: ["x"] } })).rejects.toMatchObject({
    code: "library/book-not-found",
  });
  expect(committed).toHaveLength(0);
});

test("tagging is not limited to a hundred books, and books that already match are skipped", async () => {
  rows = Array.from({ length: 250 }, (_, index) => ({ id: `b${index}`, tags: index % 2 ? ["Read"] : [] }));
  await changeBookTags(
    rows.map((row) => row.id),
    { add: ["read"] },
  );
  expect(committed).toHaveLength(1);
  expect(committed[0]).toHaveLength(125);
});

test("a change that leaves every book as it was commits nothing", async () => {
  rows = [{ id: "a", tags: ["SF"], rating: 3 }];
  await editBooks(["a"], { tags: { remove: ["Other"] }, rating: 3 });
  expect(committed).toHaveLength(0);
});
