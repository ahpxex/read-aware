/** What a plugin wants to delete is asked about first: the real context of a plugin, the real domains, the app's dialog. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { libraryBookRow } from "@tests/fixtures/native-rows";
import { type AppDom, installAppDom } from "@tests/helpers/app-dom";
import type { EventRowWire } from "@/platform/domain-events";
import { buildPluginContext } from "../runtime/plugin-context";
import { PluginDeletionDialog } from "./PluginDeletionDialog";

const REVISION = `ann1:${"0".repeat(64)}`;
const shelf = ["Walden", "Emma", "Persuasion"].map((title) => libraryBookRow(title.toLowerCase(), { title }));

let dom: AppDom;
let events: EventRowWire[];

beforeEach(async () => {
  dom = await installAppDom();
  events = [];
  const commit = (sent: { events: EventRowWire[] }) => {
    events.push(...sent.events);
    return { appended: sent.events.length, applied: sent.events.length };
  };
  dom.native
    .answer("library_load", shelf)
    .answer("library_get_book", ({ id }: { id: string }) => shelf.find((book) => book.id === id) ?? null)
    .answer("library_release_book_files", null)
    // What the app lets go with a removed book.
    .answer("book_text_remove", null)
    .answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] })
    .answer("commit_events", commit)
    .answer("annotation_inspect", ({ id }: { id: string }) =>
      id === "gone"
        ? null
        : {
            revision: REVISION,
            annotation: {
              id,
              bookId: "walden",
              type: "note",
              content: "Simplify, simplify.",
              cfiRange: null,
              chapterHref: null,
              text: "",
              createdAt: "now",
              updatedAt: "now",
            },
          },
    )
    .answer("annotations_commit", (sent: { events: EventRowWire[] }) => {
      commit(sent);
      return { atomic: true, changes: [{ annotationId: "note", revision: null }] };
    });
  await dom.render(<PluginDeletionDialog />);
});
afterEach(() => dom.cleanup());

function plugin(id = "tidy", bookId?: string) {
  const runtime = buildPluginContext(
    {
      id,
      name: "Shelf Tidy",
      version: "1",
      schemaVersion: 1,
      requires: {},
      permissions: ["library:write", "annotations:write"],
    },
    "1",
    [],
    bookId ? { mode: "book", bookId } : { mode: "all" },
  );
  runtime.lifecycle.promote();
  return runtime;
}

/** What a call of a plugin came to: nothing yet, done, or the code it was refused with. */
function outcome(call: Promise<unknown>) {
  const state = { said: "waiting" };
  call.then(
    () => (state.said = "done"),
    (error: { code?: string }) => (state.said = error.code ?? "failed"),
  );
  return state;
}
const settle = () => act(() => Bun.sleep(5));
const press = async (name: string) => {
  // A question can be agreed to once it has been up for a moment.
  await act(() => Bun.sleep(510));
  await dom.user.click(dom.screen.getByRole("button", { name }));
};

test.each([undefined, "walden"])(
  "a book is removed once the reader agreed, by a plugin limited to %p",
  async (bookId) => {
    const books = plugin("tidy", bookId).context.domains.library!.commands!.books;
    const removal = outcome(books.remove("walden"));
    await settle();
    const dialog = dom.screen.getByRole("dialog", { name: "Remove 1 book?" });
    expect(dialog.textContent).toContain("Shelf Tidy is asking for this.");
    expect(dialog.textContent).toContain("Walden");
    expect(events).toEqual([]);
    await press("Remove book");
    await settle();
    expect(removal.said).toBe("done");
    expect(events).toMatchObject([{ type: "book.removed", payload: { bookId: "walden" } }]);
  },
);

test("kept is kept, and a plugin that deletes one by one is answered once", async () => {
  const books = plugin().context.domains.library!.commands!.books;
  const other = plugin("other").context.domains.library!.commands!.books;
  const calls = [books.remove("walden"), books.remove("emma"), other.removeMany(["emma", "persuasion"])].map(outcome);
  await settle();
  await press("Keep book");
  await settle();
  expect(calls.map(({ said }) => said)).toEqual(["plugin/declined", "plugin/declined", "waiting"]);
  const dialog = dom.screen.getByRole("dialog", { name: "Remove 2 books?" });
  expect(dialog.textContent).toContain("Emma");
  expect(dialog.textContent).toContain("Persuasion");
  await press("Keep books");
  await settle();
  expect(calls[2]!.said).toBe("plugin/declined");
  expect(events).toEqual([]);
});

test("notes are asked about by their words; a change that deletes nothing is not", async () => {
  const { commands } = plugin().context.domains.annotations!;
  const on = { annotationId: "note", expectedRevision: REVISION };
  const edit = outcome(commands!.applyChanges([{ op: "updateNote", ...on, body: "Simplify." }]));
  await settle();
  expect(edit.said).toBe("done");
  const removal = outcome(commands!.applyChanges([{ op: "remove", kind: "note", ...on }]));
  await settle();
  const dialog = dom.screen.getByRole("dialog", { name: "Delete 1 highlight or note?" });
  expect(dialog.textContent).toContain("Simplify, simplify.");
  await press("Delete");
  await settle();
  expect(removal.said).toBe("done");
  expect(events.map(({ type }) => type)).toEqual(["note.updated", "note.removed"]);
});

test("what a plugin asks meanwhile becomes one question, which a second press does not answer", async () => {
  const books = plugin().context.domains.library!.commands!.books;
  const calls = ["walden", "emma", "persuasion"].map((id) => outcome(books.remove(id)));
  await settle();
  await press("Remove book");
  const dialog = dom.screen.getByRole("dialog", { name: "Remove 2 books?" });
  await dom.user.click(dom.screen.getByRole("button", { name: "Remove books" }));
  await settle();
  expect(calls.map(({ said }) => said)).toEqual(["done", "waiting", "waiting"]);
  expect(dialog.textContent).toContain("Emma");
  await press("Remove books");
  await settle();
  expect(events.map(({ payload }) => payload)).toMatchObject(shelf.map(({ id }) => ({ bookId: id })));
});

test("nothing gets past the question: no id in disguise, and no note emptied instead of deleted", async () => {
  for (const bookId of [undefined, "walden"]) {
    const books = plugin("tidy", bookId).context.domains.library!.commands!.books;
    const disguised = outcome((async () => books.remove(["walden"] as never))());
    await settle();
    expect(disguised.said).not.toMatch(/waiting|done/);
  }
  const { commands } = plugin().context.domains.annotations!;
  const emptied = outcome(
    commands!.applyChanges([{ op: "updateNote", annotationId: "note", expectedRevision: REVISION, body: " " }]),
  );
  await settle();
  expect(emptied.said).toBe("waiting");
  await press("Keep them");
  await settle();
  expect(emptied.said).toBe("plugin/declined");
  expect(events).toEqual([]);
});

test("a plugin that stops takes its question with it", async () => {
  const { context, lifecycle } = plugin();
  const removal = outcome(context.domains.library!.commands!.books.remove("walden"));
  await settle();
  expect(dom.screen.queryByRole("dialog")).not.toBeNull();
  await act(async () => lifecycle.stop());
  await settle();
  expect(removal.said).not.toBe("waiting");
  await act(() => Bun.sleep(320));
  expect(dom.screen.queryByRole("dialog")).toBeNull();
  expect(events).toEqual([]);
});
