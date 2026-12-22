/** Naming, picking, renaming and deleting a collection: what is asked for, once, and what backing out leaves alone. */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act, useState } from "react";
import type { Collection } from "@/features/library/lib/library-types";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { AddToCollectionDialog } from "./AddToCollectionDialog";
import { CollectionHeader } from "./CollectionHeader";
import { NewCollectionDialog } from "./NewCollectionDialog";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(() => app.cleanup());

const collection = (id: string, name: string): Collection => ({
  id,
  name,
  createdAt: "2026-11-01T10:00:00.000Z",
  lastOpenedAt: null,
});
const button = (name: string) => app.screen.getByRole<HTMLButtonElement>("button", { name });
const field = (name: string) => app.screen.getByRole<HTMLInputElement>("textbox", { name });

/** The dialog over the shelf's collections; creating one waits for the test. */
async function addTo(count = 2) {
  const did: string[] = [];
  const created: Array<PromiseWithResolvers<Collection | null>> = [];
  await app.render(
    <AddToCollectionDialog
      open
      count={count}
      collections={[collection("essays", "Essays"), collection("novels", "Novels")]}
      onClose={() => did.push("close")}
      onAssign={(id) => did.push(`assign ${id}`)}
      onCreate={(name) => {
        did.push(`create ${name}`);
        created.push(Promise.withResolvers());
        return created.at(-1)!.promise;
      }}
    />,
  );
  return { did, settle: (value: Collection | null) => act(async () => created.at(-1)!.resolve(value)) };
}

test("selected books go into a collection picked from the list, or out of theirs", async () => {
  const { did } = await addTo();
  expect(app.screen.getByRole("dialog", { name: "Add 2 books to…" })).toBeDefined();
  await app.user.click(button("Novels"));
  expect(did).toEqual(["assign novels", "close"]);
  await app.user.click(button("Remove from collection"));
  expect(did.slice(2)).toEqual(["assign null", "close"]);
});

test("a collection made on the spot takes the books once it exists, asked for once", async () => {
  const { did, settle } = await addTo(1);
  expect(button("Create").disabled).toBe(true);
  await app.user.type(field("New collection"), "   {Enter}");
  expect(did).toEqual([]);
  expect(button("Create").disabled).toBe(true);
  await app.user.type(field("New collection"), "To read {Enter}{Enter}");
  expect(did).toEqual(["create To read"]);
  expect(button("Create").disabled).toBe(true);
  await settle(collection("to-read", "To read"));
  expect(did.slice(1)).toEqual(["assign to-read", "close"]);
  expect(field("New collection").value).toBe("");
});

test("a collection that could not be made keeps its name in the field, to try again", async () => {
  const { did, settle } = await addTo();
  await app.user.type(field("New collection"), "To read");
  await app.user.click(button("Create"));
  await settle(null);
  expect(did).toEqual(["create To read"]);
  expect(field("New collection").value).toBe("To read");
  expect(button("Create").disabled).toBe(false);
});

test("the collection a drop makes is named before it exists; a blank name makes none", async () => {
  const did: string[] = [];
  let created = Promise.withResolvers<boolean>();
  await app.render(
    <NewCollectionDialog
      open
      count={3}
      onClose={() => did.push("close")}
      onCreate={(name) => {
        did.push(`create ${name}`);
        return created.promise;
      }}
    />,
  );
  expect(app.screen.getByRole("dialog", { name: "New collection for 3 books" })).toBeDefined();
  await app.user.type(field("Collection name"), "  {Enter}");
  expect(did).toEqual([]);
  expect(button("Create").disabled).toBe(true);

  await app.user.type(field("Collection name"), "Essays {Enter}{Enter}");
  expect(did).toEqual(["create Essays"]);
  await act(async () => created.resolve(false));
  expect(field("Collection name").value.trim()).toBe("Essays");
  created = Promise.withResolvers();
  await app.user.click(button("Create"));
  await act(async () => created.resolve(true));
  expect(did).toEqual(["create Essays", "create Essays"]);
  expect(field("Collection name").value).toBe("");
  await app.user.click(button("Cancel"));
  expect(did.at(-1)).toBe("close");
});

/** The open collection's heading, with a name its rename changes. */
function Header({ did }: { did: string[] }) {
  const [name, setName] = useState("Philosophy");
  return (
    <CollectionHeader
      collection={collection("philosophy", name)}
      count={2}
      onRename={(next) => {
        did.push(`rename ${next}`);
        setName(next);
      }}
      onDelete={() => did.push("delete")}
    />
  );
}

test("a collection is renamed in place; Escape, the same name and a blank one change nothing", async () => {
  const did: string[] = [];
  await app.render(<Header did={did} />);
  const rename = async (typed: string) => {
    await app.user.click(button("Rename collection"));
    expect(field("Collection name").value).toBe("Philosophy");
    await app.user.clear(field("Collection name"));
    await app.user.type(field("Collection name"), typed);
    expect(app.screen.queryByRole("textbox")).toBeNull();
  };
  await rename("Essays{Escape}");
  await rename("  {Enter}");
  await rename("Philosophy {Enter}");
  expect(did).toEqual([]);
  expect(app.screen.getByRole("heading", { name: "Philosophy" })).toBeDefined();
  await rename("Essays {Enter}");
  expect(did).toEqual(["rename Essays"]);
  expect(app.screen.getByRole("heading", { name: "Essays" })).toBeDefined();
});

test("a collection is deleted only once confirmed, and Cancel closes the question", async () => {
  const did: string[] = [];
  await app.render(<Header did={did} />);
  await app.user.click(button("Delete collection"));
  expect(app.screen.getByRole("dialog", { name: "Delete collection?" }).textContent).toContain(
    "Delete Philosophy? The books stay in your library",
  );
  await app.user.click(button("Cancel"));
  await eventually(() => expect(app.screen.queryByRole("dialog")).toBeNull());
  await app.user.click(button("Delete collection"));
  expect(did).toEqual([]);
  await app.user.click(button("Delete"));
  expect(did).toEqual(["delete"]);
});
