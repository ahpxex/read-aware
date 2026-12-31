/**
 * Settings → Customize as the desktop app runs it: `MenuSurfaceEditor` over
 * the arrangement the reader saved (device-local settings, through the app's
 * KV seam and its write queue) and the items plugins contribute (the plugin
 * store's header actions, as a running plugin registers them). Only the
 * native store answers (`set_kv`, `set_kv_batch`, `text_services_list`).
 *
 * Items are found as a reader finds them: buttons named for the item, in
 * lists named for the zone (the bar, the More menu). They are arranged by
 * drag and by the keyboard alone, through each item's menu of moves.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { LocalWriteFailureToasts } from "@/components/LocalWriteFailureToasts";
import { contributionKey } from "@/features/plugins/lib/plugin-types";
import { registerHeaderActionContribution } from "@/features/plugins/state/contributions";
import { MENU_CONFIG_KEY, menuConfigAtom, type MenuConfig } from "../state/menu-config";
import { MenuSurfaceEditor } from "./MenuSurfaceEditor";
import { MenuSurfaceReset } from "./MenuSurfaceReset";

let app: AppDom;
let registrations: Array<{ dispose(): void }> = [];
beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("text_services_list", { lookUp: true, share: false, apps: [] });
  // Never arranged: every surface starts from its defaults.
  await seedLocalKV({ [MENU_CONFIG_KEY]: null });
});
afterEach(async () => {
  // Unmounted first, so a plugin leaving is not an update to a screen still shown.
  await app.cleanup();
  for (const registration of registrations.splice(0)) registration.dispose();
});

/** What a drag event carries, recorded: WebKit only starts a drag that has data. */
function dataTransfer() {
  const data = new Map<string, string>();
  return {
    data,
    effectAllowed: "uninitialized",
    dropEffect: "none",
    setData: (type: string, value: string) => void data.set(type, value),
    getData: (type: string) => data.get(type) ?? "",
  };
}

/** One HTML5 drag event; user-event has no drag and drop of its own. */
function fire(target: Element, type: string, transfer: ReturnType<typeof dataTransfer>) {
  const event = new app.window.Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", { value: transfer });
  target.dispatchEvent(event);
}

/** A zone of the editor: the list named for it. */
const zone = (name: string) => app.screen.getByRole("list", { name });
/** The items a zone shows, in order: each a button named for its item. */
const itemsIn = (name: string) => app.within(zone(name)).queryAllByRole("button");
/** Every item the editor shows, bar first. */
const items = () => app.screen.getAllByRole("list").flatMap((list) => app.within(list).queryAllByRole("button"));

/** The zone shows exactly these items, in this order, each found by its name. */
function expectItems(name: string, names: string[]) {
  const region = app.within(zone(name));
  const shown = region.queryAllByRole("button");
  expect(
    shown.map((button) => names.findIndex((item) => region.queryByRole("button", { name: item }) === button)),
  ).toEqual(names.map((_, index) => index));
}

/** The device-local arrangement the editor last saved. */
function lastSaved(): MenuConfig {
  const writes = app.native.callsTo("set_kv") as Array<{ key: string; value: string }>;
  const write = writes.findLast((call) => call.key === MENU_CONFIG_KEY);
  if (!write) throw new Error("No arrangement was saved");
  return JSON.parse(write.value) as MenuConfig;
}

/** The polite announcement of where a moved item went. */
const announced = (text: string) => app.screen.getByText(text);

/** The shelf header's plugin popup, as the running plugin registers it; the
 *  screen settles on its arrival. */
async function startHighlights() {
  let registration: { dispose(): void } | undefined;
  await act(async () => {
    registration = registerHighlights();
  });
  return registration!;
}

function registerHighlights() {
  const registration = registerHeaderActionContribution({
    key: contributionKey("highlights", "recent"),
    pluginId: "highlights",
    pluginName: "Highlights",
    id: "recent",
    title: "Recent highlights",
    surface: "shelf",
    view: () => ({ type: "text", text: "" }) as never,
  });
  registrations.push(registration);
  return registration;
}

// a98c9604: WebKit refuses to start an HTML5 drag whose dataTransfer holds no
// data, so dragging an item in Customize did nothing at all in the app.
test("dragging an item gives the drag a payload, and dropping it before another reorders the bar", async () => {
  app.native.answer("set_kv", null);
  await app.render(<MenuSurfaceEditor surface="primaryNav" />);
  expectItems("Primary navigation", ["Library", "Agent", "Notes"]);
  const first = app.screen.getByRole("button", { name: "Library" });
  const second = app.screen.getByRole("button", { name: "Agent" });

  const transfer = dataTransfer();
  await act(async () => fire(second, "dragstart", transfer));
  expect(transfer.data.get("text/plain")).toBe("core:agent");
  expect(transfer.effectAllowed).toBe("move");
  await act(async () => {
    fire(first, "dragover", transfer);
    fire(first, "drop", transfer);
    fire(second, "dragend", transfer);
  });

  expectItems("Primary navigation", ["Agent", "Library", "Notes"]);
  // Saved on the device, as the header reads it next launch.
  await eventually(() => expect(app.native.callsTo("set_kv")).toHaveLength(1));
  const [write] = app.native.callsTo("set_kv") as Array<{ key: string; value: string }>;
  const saved = JSON.parse(write!.value) as MenuConfig;
  expect(saved.primaryNav.visible).toEqual(["core:agent", "core:library", "core:annotations"]);
});

test("an arrangement the store refuses goes back to the saved one, and says it was not saved", async () => {
  const arranged: Partial<MenuConfig> = {
    primaryNav: { visible: ["core:agent", "core:library", "core:annotations"], overflow: [] },
  };
  await seedLocalKV({ [MENU_CONFIG_KEY]: JSON.stringify(arranged) });
  await app.render(
    <>
      <LocalWriteFailureToasts />
      <MenuSurfaceReset surface="primaryNav" />
      <MenuSurfaceEditor surface="primaryNav" />
    </>,
  );
  expectItems("Primary navigation", ["Agent", "Library", "Notes"]);
  app.native.fail("set_kv", "db/locked", "database is locked");

  await app.user.click(app.screen.getByRole("button", { name: "Reset to defaults" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  expectItems("Primary navigation", ["Agent", "Library", "Notes"]);
  expect(getDefaultStore().get(menuConfigAtom).primaryNav.visible).toEqual([
    "core:agent",
    "core:library",
    "core:annotations",
  ]);
});

test("the way back to the defaults is offered once a surface is arranged, and leaves with the arrangement", async () => {
  app.native.answer("set_kv", null);
  await app.render(
    <>
      <MenuSurfaceReset surface="shelfHeader" />
      <MenuSurfaceEditor surface="shelfHeader" />
    </>,
  );
  const reset = () => app.screen.queryByRole("button", { name: "Reset to defaults" });
  expect(reset()).toBeNull();
  // A plugin that arrives is no arrangement of the reader's.
  await startHighlights();
  expect(reset()).toBeNull();

  await app.user.click(app.screen.getByRole("button", { name: "Search" }));
  await app.user.click(app.screen.getByRole("menuitem", { name: "Move right" }));
  expectItems("Shelf header", ["Import book", "Search", "Shelf view", "Stats", "Settings"]);
  await app.user.click(reset()!);
  expectItems("Shelf header", ["Search", "Import book", "Shelf view", "Stats", "Settings"]);
  expect(reset()).toBeNull();
});

test("a plugin's item joins the More menu when it starts, leaves it when it stops, and keeps the place it was given", async () => {
  app.native.answer("set_kv", null);
  await app.render(<MenuSurfaceEditor surface="shelfHeader" />);
  expect(app.screen.queryByRole("button", { name: "Recent highlights" })).toBeNull();
  const before = items().length;

  let highlights = await startHighlights();
  // New capability arrives quietly: at the end of the More menu.
  expect(items()).toHaveLength(before + 1);
  expect(itemsIn("Shelf header: More menu").at(-1)).toBe(app.screen.getByRole("button", { name: "Recent highlights" }));

  // Placed first on the bar.
  const transfer = dataTransfer();
  await act(async () => fire(app.screen.getByRole("button", { name: "Recent highlights" }), "dragstart", transfer));
  await act(async () => {
    fire(itemsIn("Shelf header")[0]!, "dragover", transfer);
    fire(itemsIn("Shelf header")[0]!, "drop", transfer);
  });
  await eventually(() => expect(app.native.callsTo("set_kv")).toHaveLength(1));

  // The plugin stops: its item leaves the editor, its place stays in the arrangement.
  await act(async () => highlights.dispose());
  expect(items()).toHaveLength(before);
  expect(getDefaultStore().get(menuConfigAtom).shelfHeader.visible[0]).toBe("plugin:highlights:recent");

  // Started again, it is back where it was put.
  highlights = await startHighlights();
  expect(itemsIn("Shelf header")[0]).toBe(app.screen.getByRole("button", { name: "Recent highlights" }));
  expect(getDefaultStore().get(menuConfigAtom).shelfHeader.visible[0]).toBe("plugin:highlights:recent");
  expect(items()).toHaveLength(before + 1);
});

test("stored ids of items that no longer exist are skipped, and the rest keep their order", async () => {
  const stored = {
    primaryNav: { visible: ["core:annotations", "core:gone", "core:library"], overflow: [] },
    shelfHeader: "not a layout",
  };
  await seedLocalKV({ [MENU_CONFIG_KEY]: JSON.stringify(stored) });
  await app.render(<MenuSurfaceEditor surface="primaryNav" />);

  expectItems("Primary navigation", ["Notes", "Library", "Agent"]);
});

test("every item is a button named for it, in a list named for its zone, that opens its moves", async () => {
  registerHighlights();
  await app.render(<MenuSurfaceEditor surface="shelfHeader" />);

  expectItems("Shelf header", ["Search", "Import book", "Shelf view", "Stats", "Settings"]);
  expectItems("Shelf header: More menu", ["Import folder", "Recent highlights"]);
  // A plugin's item is named for itself and described by the plugin it comes from.
  const highlights = app.screen.getByRole("button", { name: "Recent highlights" });
  const description = app.document.getElementById(highlights.getAttribute("aria-describedby") ?? "");
  expect(description?.textContent).toBe("Highlights");

  await app.user.click(app.screen.getByRole("button", { name: "Search" }));
  expect(app.screen.getAllByRole("menuitem").map((entry) => entry.textContent)).toEqual([
    "Move right",
    "Move to the More menu",
  ]);
  await app.user.keyboard("{Escape}");
  await app.user.click(highlights);
  expect(app.screen.getAllByRole("menuitem").map((entry) => entry.textContent)).toEqual([
    "Move left",
    "Move to Shelf header",
  ]);
});

test("the keyboard alone moves an item along the bar, into the More menu and back, and the device keeps it", async () => {
  app.native.answer("set_kv", null);
  await app.render(<MenuSurfaceEditor surface="shelfHeader" />);
  const search = () => app.screen.getByRole("button", { name: "Search" });

  await app.user.tab();
  expect(app.document.activeElement).toBe(search());
  // Its menu opens on its first move; Enter takes it.
  await app.user.keyboard("{Enter}");
  expect(app.document.activeElement).toBe(app.screen.getByRole("menuitem", { name: "Move right" }));
  await app.user.keyboard("{Enter}");

  expectItems("Shelf header", ["Import book", "Search", "Shelf view", "Stats", "Settings"]);
  expect(app.document.activeElement).toBe(search());
  expect(announced("Search moved to Shelf header, position 2 of 5.")).toBeDefined();
  await eventually(() =>
    expect(lastSaved().shelfHeader.visible).toEqual([
      "core:import",
      "core:search",
      "core:viewControl",
      "core:stats",
      "core:settings",
    ]),
  );

  // Its last move puts it at the end of the More menu, where focus follows it.
  await app.user.keyboard("{Enter}{End}{Enter}");
  expectItems("Shelf header", ["Import book", "Shelf view", "Stats", "Settings"]);
  expectItems("Shelf header: More menu", ["Import folder", "Search"]);
  expect(app.document.activeElement).toBe(search());
  expect(announced("Search moved to Shelf header: More menu, position 2 of 2.")).toBeDefined();
  await eventually(() => expect(lastSaved().shelfHeader.overflow).toEqual(["core:importFolder", "core:search"]));

  // And back to the end of the bar.
  await app.user.keyboard("{Enter}");
  expect(app.document.activeElement).toBe(app.screen.getByRole("menuitem", { name: "Move left" }));
  await app.user.keyboard("{ArrowDown}{Enter}");
  expectItems("Shelf header", ["Import book", "Shelf view", "Stats", "Settings", "Search"]);
  expect(app.document.activeElement).toBe(search());
  expect(announced("Search moved to Shelf header, position 5 of 5.")).toBeDefined();
  await eventually(() => expect(lastSaved().shelfHeader.visible.at(-1)).toBe("core:search"));
});

test("a page moved by the keyboard crosses from the navigation to the shelf header, and the page that took its place has the focus", async () => {
  app.native.answer("set_kv", null);
  await app.render(
    <>
      <MenuSurfaceEditor surface="primaryNav" />
      <MenuSurfaceEditor surface="shelfHeader" />
    </>,
  );

  app.screen.getByRole("button", { name: "Notes" }).focus();
  await app.user.keyboard("{Enter}");
  expect(app.screen.getAllByRole("menuitem").map((entry) => entry.textContent)).toEqual([
    "Move left",
    "Move to Shelf header",
  ]);
  await app.user.keyboard("{End}{Enter}");

  expectItems("Primary navigation", ["Library", "Agent"]);
  expectItems("Shelf header", ["Search", "Import book", "Shelf view", "Stats", "Settings", "Notes"]);
  // The two surfaces are arranged on pages of their own: focus stays on this one.
  expect(app.document.activeElement).toBe(app.screen.getByRole("button", { name: "Agent" }));
  expect(announced("Notes moved to Shelf header, position 6 of 6.")).toBeDefined();
  await eventually(() => expect(lastSaved().primaryNav.visible).toEqual(["core:library", "core:agent"]));

  // The navigation keeps at least one page: its last one cannot leave.
  for (const name of ["Library", "Agent"]) {
    app.screen.getByRole("button", { name }).focus();
    await app.user.keyboard("{Enter}");
    const out = app.screen.getByRole("menuitem", { name: "Move to Shelf header" });
    if (name === "Library") {
      await app.user.click(out);
    } else {
      expect(out.hasAttribute("disabled")).toBe(true);
      await app.user.keyboard("{Escape}");
    }
  }
  expectItems("Primary navigation", ["Agent"]);
});

test("the pages the navigation does not hold are listed below it, and one press adds one, until it is full", async () => {
  app.native.answer("set_kv", null);
  for (const [id, title] of [
    ["feeds", "Feeds"],
    ["words", "Words"],
  ] as const) {
    registrations.push(
      registerHeaderActionContribution({
        key: contributionKey(id, "page"),
        pluginId: id,
        pluginName: title,
        id: "page",
        title,
        surface: "shelf",
        presentation: "page",
        view: () => ({ type: "text", text: "" }) as never,
      }),
    );
  }
  await app.render(
    <>
      <MenuSurfaceEditor surface="primaryNav" />
      <MenuSurfaceEditor surface="shelfHeader" />
    </>,
  );
  const add = (page: string) => app.screen.queryByRole("button", { name: `Add ${page} to the navigation` });
  expect(itemsIn("Pages you can add")).toHaveLength(3);

  await app.user.click(add("Stats")!);
  expectItems("Primary navigation", ["Library", "Agent", "Notes", "Stats"]);
  // It left the shelf header, and focus is on it in its new place, which is announced.
  expectItems("Shelf header", ["Search", "Import book", "Shelf view", "Settings"]);
  expect(app.document.activeElement).toBe(app.screen.getByRole("button", { name: "Stats" }));
  expect(announced("Stats moved to Primary navigation, position 4 of 4.")).toBeDefined();
  await eventually(() => expect(lastSaved().primaryNav.visible.at(-1)).toBe("core:stats"));

  // Four are all it holds: the others wait, and the list says why.
  expect(add("Stats")).toBeNull();
  const full = "The navigation is full. Move a page out of it to add another.";
  expect(itemsIn(full)).toHaveLength(2);
  for (const button of itemsIn(full)) expect(button.hasAttribute("disabled")).toBe(true);

  await app.user.click(app.screen.getByRole("button", { name: "Notes" }));
  await app.user.click(app.screen.getByRole("menuitem", { name: "Move to Shelf header" }));
  expect(itemsIn("Pages you can add")).toHaveLength(3);
  await app.user.click(add("Feeds")!);
  expectItems("Primary navigation", ["Library", "Agent", "Stats", "Feeds"]);
});

test("a keyboard move the store refuses goes back, and says it was not saved", async () => {
  const arranged: Partial<MenuConfig> = {
    readerHeader: {
      visible: ["core:chat", "core:bookmark", "core:find", "core:navigator", "core:appearance"],
      overflow: [],
    },
  };
  await seedLocalKV({ [MENU_CONFIG_KEY]: JSON.stringify(arranged) });
  await app.render(
    <>
      <LocalWriteFailureToasts />
      <MenuSurfaceEditor surface="readerHeader" />
    </>,
  );
  // No reading mode is installed, so its item is not offered.
  const saved = ["Chat", "Bookmark this page", "Search this book", "Appearance"];
  expectItems("Reader header", saved);
  app.native.fail("set_kv", "db/locked", "database is locked");

  app.screen.getByRole("button", { name: "Chat" }).focus();
  await app.user.keyboard("{Enter}{End}{Enter}");

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  await eventually(() => expectItems("Reader header", saved));
  expectItems("Reader header: More menu", []);
  expect(getDefaultStore().get(menuConfigAtom).readerHeader.visible[0]).toBe("core:chat");
});
