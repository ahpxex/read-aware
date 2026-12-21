/**
 * Settings → Customize as the desktop app runs it: `MenuSurfaceEditor` over
 * the arrangement the reader saved (device-local settings, through the app's
 * KV seam and its write queue) and the items plugins contribute (the plugin
 * store's header actions, as a running plugin registers them). Only the
 * native store answers (`set_kv`, `set_kv_batch`, `text_services_list`).
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import { act } from "react";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import { seedLocalKV } from "@tests/helpers/local-kv";
import { LocalWriteFailureToasts } from "@/components/LocalWriteFailureToasts";
import { contributionKey } from "@/features/plugins/lib/plugin-types";
import { registerHeaderActionContribution } from "@/features/plugins/state/plugin-store";
import { MENU_CONFIG_KEY, menuConfigAtom, type MenuConfig } from "../state/menu-config";
import { MenuSurfaceEditor } from "./MenuSurfaceEditor";

let app: AppDom;
let registrations: Array<{ dispose(): void }> = [];
beforeEach(async () => {
  app = await installAppDom();
  app.native.answer("text_services_list", { lookUp: true, share: false, apps: [] });
  // Never arranged: every surface starts from its defaults.
  await seedLocalKV({ [MENU_CONFIG_KEY]: null });
});
afterEach(async () => {
  for (const registration of registrations.splice(0)) registration.dispose();
  await app.cleanup();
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

/** The editor's items: drag handles with no role of their own, so they are found by their drag attribute. */
const items = () => [...app.document.querySelectorAll("[draggable='true']")];
const labels = () => items().map((item) => item.textContent);

/** The shelf header's plugin popup, as the running plugin registers it. */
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
  expect(labels()).toEqual(["Library", "Agent", "Notes"]);
  const [first, second] = items();

  const transfer = dataTransfer();
  await act(async () => fire(second!, "dragstart", transfer));
  expect(transfer.data.get("text/plain")).toBe("core:agent");
  expect(transfer.effectAllowed).toBe("move");
  await act(async () => {
    fire(first!, "dragover", transfer);
    fire(first!, "drop", transfer);
    fire(second!, "dragend", transfer);
  });

  expect(labels()).toEqual(["Agent", "Library", "Notes"]);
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
      <MenuSurfaceEditor surface="primaryNav" />
    </>,
  );
  expect(labels()).toEqual(["Agent", "Library", "Notes"]);
  app.native.fail("set_kv", "db/locked", "database is locked");

  await app.user.click(app.screen.getByRole("button", { name: "Reset to defaults" }));

  const toast = await app.screen.findByRole("status");
  expect(toast.textContent).toContain("The local database is busy. Try again in a moment.");
  expect(toast.textContent).not.toContain("database is locked");
  expect(labels()).toEqual(["Agent", "Library", "Notes"]);
  expect(getDefaultStore().get(menuConfigAtom).primaryNav.visible).toEqual([
    "core:agent",
    "core:library",
    "core:annotations",
  ]);
});

test("a plugin's item joins the More menu when it starts, leaves it when it stops, and keeps the place it was given", async () => {
  app.native.answer("set_kv", null);
  await app.render(<MenuSurfaceEditor surface="shelfHeader" />);
  expect(labels()).not.toContain("Recent highlights · Highlights");
  const before = items().length;

  let highlights = registerHighlights();
  await act(async () => {});
  // New capability arrives quietly: at the end of the More menu.
  expect(items()).toHaveLength(before + 1);
  expect(items().at(-1)?.textContent).toBe("Recent highlightsHighlights");

  // Placed first on the bar.
  const transfer = dataTransfer();
  await act(async () => fire(items().at(-1)!, "dragstart", transfer));
  await act(async () => {
    fire(items()[0]!, "dragover", transfer);
    fire(items()[0]!, "drop", transfer);
  });
  await eventually(() => expect(app.native.callsTo("set_kv")).toHaveLength(1));

  // The plugin stops: its item leaves the editor, its place stays in the arrangement.
  await act(async () => highlights.dispose());
  expect(items()).toHaveLength(before);
  expect(getDefaultStore().get(menuConfigAtom).shelfHeader.visible[0]).toBe("plugin:highlights:recent");

  // Started again, it is back where it was put.
  highlights = registerHighlights();
  await act(async () => {});
  expect(items()[0]?.textContent).toBe("");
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

  expect(labels()).toEqual(["Notes", "Library", "Agent"]);
});
