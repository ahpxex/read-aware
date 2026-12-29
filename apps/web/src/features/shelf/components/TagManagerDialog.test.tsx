/**
 * The shelf's tag manager as the desktop app runs it: the dialog,
 * `useTagManager`, the library domain's tag reads and commands and their event
 * commit, with only the native store answered (`library_list_tags`,
 * `commit_events`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import type { TagSummary } from "@read-aware/core";
import { wait } from "@read-aware/ui/testing";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { TagManagerDialog } from "./TagManagerDialog";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

/** The store's tags, read again whenever the library changes. */
function storeTags(initial: TagSummary[]) {
  let stored = initial;
  app.native.answer("library_list_tags", () => stored);
  return {
    list(next: TagSummary[]) {
      stored = next;
    },
  };
}

function committed() {
  const commits = app.native.callsTo("commit_events") as Array<{ events: Array<{ type: string; payload: unknown }> }>;
  return commits.flatMap((commit) => commit.events.map((event) => [event.type, event.payload]));
}

test("renaming a tag onto another merges the two through the event log, and the list follows", async () => {
  const store = storeTags([
    { name: "Fantasy", bookCount: 3 },
    { name: "Sci-fi", bookCount: 2 },
  ]);
  await app.render(<TagManagerDialog open onClose={() => {}} />);
  await app.screen.findByRole("dialog", { name: "Tags" });
  expect(app.screen.getByText("Sci-fi")).toBeDefined();

  await app.user.click(app.screen.getByRole("button", { name: "Rename Sci-fi" }));
  const field = app.screen.getByRole("textbox", { name: "New name for Sci-fi" });
  await app.user.clear(field);
  await app.user.type(field, "fantasy");
  // A name another tag already has (in any case) is a merge, and says so first.
  expect(app.screen.getByText("“Fantasy” already exists: the two tags will become one.")).toBeDefined();

  app.native.answer("commit_events", () => {
    store.list([{ name: "Fantasy", bookCount: 5 }]);
    return { appended: 1, applied: 1 };
  });
  // Every library change also reloads the app's reading time (state/ui.ts).
  app.native.answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] });
  await app.user.click(app.screen.getByRole("button", { name: "Merge" }));

  expect(committed()).toEqual([["tag.renamed", { from: "Sci-fi", to: "fantasy" }]]);
  // The commit invalidates the library: the manager reads the merged list.
  await app.screen.findByText("5 books");
  expect(app.screen.queryByText("Sci-fi")).toBeNull();
  expect(app.screen.queryByRole("textbox")).toBeNull();
});

test("a removal the store refuses keeps the tag and the confirmation, and says why", async () => {
  storeTags([{ name: "Sci-fi", bookCount: 2 }]);
  await app.render(<TagManagerDialog open onClose={() => {}} />);
  await app.user.click(await app.screen.findByRole("button", { name: "Remove Sci-fi" }));
  expect(app.screen.getByText("Take “Sci-fi” off every book that has it?")).toBeDefined();
  app.native.fail("commit_events", "db/locked", "database is locked");

  await app.user.click(app.screen.getByRole("button", { name: "Remove" }));

  // Told in the app's words, not the store's.
  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("Couldn’t remove the tag");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  // Nothing was removed, so the choice is still there to make again.
  expect(app.screen.getByText("Take “Sci-fi” off every book that has it?")).toBeDefined();
  expect(app.screen.getByRole("button", { name: "Remove" }).hasAttribute("disabled")).toBe(false);
});

test("tags the store cannot read are an error with a retry, never the empty shelf's hint", async () => {
  app.native.fail("library_list_tags", "db/locked", "database is locked");
  await app.render(<TagManagerDialog open onClose={() => {}} />);

  await app.screen.findByText("Couldn’t read your tags");
  expect(app.screen.queryByText(/No tags yet/)).toBeNull();

  storeTags([{ name: "Sci-fi", bookCount: 2 }]);
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));
  expect(await app.screen.findByText("Sci-fi")).toBeDefined();
});

test("opening the manager reads the tags once", async () => {
  storeTags([{ name: "Sci-fi", bookCount: 2 }]);
  await app.render(<TagManagerDialog open onClose={() => {}} />);
  await app.screen.findByText("Sci-fi");
  await wait(0);

  expect(app.native.callsTo("library_list_tags")).toHaveLength(1);
});
