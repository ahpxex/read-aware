import { expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { causalActor } from "@/platform/domain-actor";
import type {
  ContextActionInput,
  PluginContextAction,
  PluginDisposable,
  PluginHeaderAction,
} from "../lib/plugin-types";
import { contextActionItems } from "../lib/context-action-items";
import { contextActionsAtom, headerActionsAtom } from "../state/contributions";
import { buildPluginContext } from "./plugin-context";

function fixture() {
  const disposables: PluginDisposable[] = [];
  const { context, lifecycle } = buildPluginContext(
    { id: "context-test", name: "Context test", version: "1.0.0", schemaVersion: 1, permissions: [], requires: {} },
    "1.0.0",
    disposables,
  );
  lifecycle.promote();
  return {
    context,
    close: () => {
      for (const item of disposables.reverse()) item.dispose();
    },
  };
}

test("context menus select their target and forward only a fresh public metadata snapshot", () => {
  const { context, close } = fixture();
  const calls: ContextActionInput[] = [];
  try {
    for (const surface of ["book", "collection"] as const)
      context.contributions.contextActions.register({
        id: surface,
        title: surface,
        surface,
        run(input) {
          calls.push(input);
        },
      });
    const actions = getDefaultStore().get(contextActionsAtom);
    const book = { id: "b", title: "Book", author: "Author", filePath: "/private/book", notes: "private" };
    const bookItems = contextActionItems(actions, { surface: "book", book });
    expect(bookItems.map((item) => item.label)).toEqual(["book"]);
    expect(calls).toEqual([]);
    book.title = "Changed after rendering";
    bookItems[0].onClick();
    expect(calls[0]).toEqual({ surface: "book", book: { id: "b", title: "Book", author: "Author" } });
    if (calls[0].surface === "book") calls[0].book.title = "Changed by callback";
    bookItems[0].onClick();
    expect(calls[1]).toEqual({ surface: "book", book: { id: "b", title: "Book", author: "Author" } });
    const collection = {
      id: "c",
      name: "Collection",
      covers: [{ id: "b", title: "Private", author: "Private", format: "epub" as const, coverUrl: "private" }],
      count: 45,
    };
    contextActionItems(actions, { surface: "collection", collection })[0].onClick();
    expect(calls[2]).toEqual({ surface: "collection", collection: { id: "c", name: "Collection" } });
    expect(context.domains.library).toBeUndefined();
  } finally {
    close();
  }
});

test("context actions share dynamic state and exact registration retirement", async () => {
  const { context, close } = fixture();
  try {
    const action: PluginContextAction = { id: "one", title: "One", surface: "book", run() {} };
    const first = context.contributions.contextActions.register(action);
    const cached = getDefaultStore().get(contextActionsAtom)[0];
    const input: ContextActionInput = { surface: "book", book: { id: "b", title: "B" } };
    await first.updateState({ revision: 1, visible: true, enabled: false, checked: true });
    expect(contextActionItems(getDefaultStore().get(contextActionsAtom), input)[0]).toMatchObject({
      disabled: true,
      checked: true,
    });
    expect(() => cached.run(input)).toThrow(expect.objectContaining({ code: "plugin/action-disabled" }));
    await first.updateState({ revision: 2, visible: false, enabled: true });
    expect(contextActionItems(getDefaultStore().get(contextActionsAtom), input)).toEqual([]);
    const next = context.contributions.contextActions.register(action);
    expect(await first.updateState({ revision: 3, visible: true, enabled: true })).toEqual({ status: "inactive" });
    expect(() => cached.run(input)).toThrow(expect.objectContaining({ code: "plugin/unavailable" }));
    first.dispose();
    expect(getDefaultStore().get(contextActionsAtom)).toHaveLength(1);
    next.dispose();
    expect(getDefaultStore().get(contextActionsAtom)).toEqual([]);
  } finally {
    close();
  }
});

test("header surfaces validate and only the shelf can take over the page", () => {
  const { context, close } = fixture();
  try {
    for (const surface of ["reader", "agent", "shelf"] as const)
      context.contributions.headerActions.register({
        id: surface,
        title: surface,
        surface,
        presentation: "page",
        view: () => ({ kind: "detail", content: [] }),
      });
    expect(
      getDefaultStore()
        .get(headerActionsAtom)
        .map((action) => [action.surface, action.presentation]),
    ).toEqual([
      ["reader", "popup"],
      ["agent", "popup"],
      ["shelf", "page"],
    ]);
    expect(() =>
      context.contributions.headerActions.register({ surface: "unknown" } as unknown as PluginHeaderAction),
    ).toThrow(expect.objectContaining({ code: "plugin/invalid-input" }));
    expect(() =>
      context.contributions.contextActions.register({ surface: "unknown" } as unknown as PluginContextAction),
    ).toThrow(expect.objectContaining({ code: "plugin/invalid-input" }));
  } finally {
    close();
  }
});

test("the books selected together go to the plugin as one list, without those it was not given", () => {
  const disposables: PluginDisposable[] = [];
  const { context, lifecycle } = buildPluginContext(
    { id: "one-book", name: "One book", version: "1.0.0", schemaVersion: 1, permissions: [], requires: {} },
    "1.0.0",
    disposables,
    { mode: "book", bookId: "mine" },
  );
  lifecycle.promote();
  const calls: ContextActionInput[] = [];
  try {
    context.contributions.contextActions.register({
      id: "all",
      title: "All",
      surface: "books",
      run: (input) => void calls.push(input),
    });
    const actions = getDefaultStore().get(contextActionsAtom);
    const mine = { id: "mine", title: "Mine", author: "A", filePath: "/private/mine" };
    const other = { id: "other", title: "Other" };
    expect(contextActionItems(actions, { surface: "book", book: mine })).toEqual([]);
    contextActionItems(actions, { surface: "books", books: [mine, other] })[0]!.onClick();
    expect(calls).toEqual([{ surface: "books", books: [{ id: "mine", title: "Mine", author: "A" }] }]);
    expect(() => actions[0]!.run({ surface: "books", books: [other] })).toThrow(
      expect.objectContaining({ code: "plugin/object-access-denied" }),
    );
  } finally {
    for (const item of disposables.reverse()) item.dispose();
  }
});

test("a plugin that may not read the library looks up only the books the reader chose its action on", async () => {
  const disposables: PluginDisposable[] = [];
  const { context, contextForActor, lifecycle } = buildPluginContext(
    {
      id: "look-up",
      name: "Look up",
      version: "1.0.0",
      schemaVersion: 1,
      permissions: ["library:metadata"],
      requires: {},
    },
    "1.0.0",
    disposables,
  );
  lifecycle.promote();
  const { contextActions, metadataProviders } = context.contributions;
  const refused = expect.objectContaining({ code: "plugin/object-access-denied" });
  try {
    for (const surface of ["book", "books"] as const)
      contextActions.register({ id: surface, title: surface, surface, run() {} });
    const actions = getDefaultStore().get(contextActionsAtom);
    // Its ids alone (the shelf's labels hand those out) open no book.
    await expect(metadataProviders!.lookUp("chosen")).rejects.toEqual(refused);
    contextActionItems(actions, { surface: "books", books: [{ id: "chosen", title: "Chosen" }] })[0]!.onClick();
    contextActionItems(actions, { surface: "book", book: { id: "alone", title: "Alone" } })[0]!.onClick();
    // Past the check, there is no provider to ask.
    const asked = expect.objectContaining({ code: "plugin/service-unavailable" });
    await expect(metadataProviders!.lookUp("chosen")).rejects.toEqual(asked);
    await expect(metadataProviders!.lookUp("alone")).rejects.toEqual(asked);
    await expect(metadataProviders!.lookUp("another")).rejects.toEqual(refused);
    // A Worker's calls come through a context of their own: what the reader chose holds there too.
    const itsCalls = contextForActor(causalActor("plugin:look-up")).contributions.metadataProviders!;
    await expect(itsCalls.lookUp("chosen")).rejects.toEqual(asked);
    await expect(itsCalls.lookUp("another")).rejects.toEqual(refused);
  } finally {
    for (const item of disposables.reverse()) item.dispose();
  }
});
