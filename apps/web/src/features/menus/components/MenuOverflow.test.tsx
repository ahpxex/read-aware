import { afterAll, beforeAll, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { initI18n } from "@/i18n";
import { Popover } from "@read-aware/ui";
import { MenuOverflow, menuOverflowRowClass, type MenuOverflowAction, type MenuOverflowEntry } from "./MenuOverflow";

const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost" });
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  IS_REACT_ACT_ENVIRONMENT: true,
};
const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);

beforeAll(async () => {
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  await initI18n("en");
});
afterAll(() => {
  for (const [key, descriptor] of saved)
    if (descriptor) Object.defineProperty(globalThis, key, descriptor);
    else Reflect.deleteProperty(globalThis, key);
  dom.window.close();
});

const action = (id: string, run: () => void = () => {}): MenuOverflowAction => ({ id, label: id, run });

async function openMenu(entries: MenuOverflowEntry[], ...moreGroups: MenuOverflowEntry[][]) {
  const container = dom.window.document.getElementById("root")!;
  let root!: Root;
  await act(async () => {
    root = createRoot(container);
    root.render(createElement(MenuOverflow, { entries, moreGroups }));
  });
  const trigger = container.querySelector("button[aria-label='More']") as HTMLElement | null;
  if (trigger) await act(async () => trigger.click());
  return { container, root, trigger };
}

/** The menu's rows in order, a divider shown as "—". */
function rows(container: Element) {
  return [...container.querySelectorAll("ul > li")].flatMap((item) => [
    ...(item.querySelector("hr") ? ["—"] : []),
    item.textContent?.trim() ?? "",
  ]);
}

test("further groups follow the entries, each set apart by a divider", async () => {
  let ran = "";
  const { container, root } = await openMenu(
    [action("import"), action("stats")],
    [action("select", () => (ran = "select"))],
  );
  try {
    expect(rows(container)).toEqual(["import", "stats", "—", "select"]);
    const select = [...container.querySelectorAll("button")].find((b) => b.textContent?.trim() === "select")!;
    await act(async () => select.click());
    expect(ran).toBe("select");
  } finally {
    await act(async () => root.unmount());
  }
});

test("an empty group leaves no divider", async () => {
  const { container, root, trigger } = await openMenu([], [action("select"), action("tags")], [], [action("settings")]);
  try {
    expect(trigger).not.toBeNull();
    expect(rows(container)).toEqual(["select", "tags", "—", "settings"]);
  } finally {
    await act(async () => root.unmount());
  }
});

test("with neither, there is no menu", async () => {
  const { root, trigger } = await openMenu([], []);
  try {
    expect(trigger).toBeNull();
  } finally {
    await act(async () => root.unmount());
  }
});

/** A widget whose own popover opens from its trigger, as the shelf view menu does in the dots menu. */
const viewWidget = (
  <Popover
    align="right"
    className="block"
    triggerClassName={menuOverflowRowClass}
    trigger={<span className="min-w-0 flex-1 truncate">Shelf view</span>}
  >
    <p>Layout, grouping and sort.</p>
  </Popover>
);

/** The buttons a keyboard can reach (no `tabindex=-1`, not disabled), by their visible text. */
function focusableButtons(container: Element, text: string) {
  return [...container.ownerDocument.querySelectorAll<HTMLButtonElement>("button")].filter(
    (button) => button.textContent?.trim() === text && button.tabIndex >= 0 && !button.disabled,
  );
}

test("a widget placed in the dots menu is the row itself, and opens its own popover there", async () => {
  const { container, root } = await openMenu([action("import"), { id: "core:viewControl", row: viewWidget }], []);
  try {
    expect(rows(container)).toEqual(["import", "Shelf view"]);
    // The widget lives in the menu only: its trigger is the row, and nothing
    // else (an inline copy, a hidden twin) offers a second way in.
    const triggers = focusableButtons(container, "Shelf view");
    expect(triggers).toHaveLength(1);
    const row = [...container.querySelectorAll("ul > li")][1]!;
    expect(row.contains(triggers[0]!)).toBe(true);
    expect(row.querySelectorAll("button")).toHaveLength(1);

    await act(async () => triggers[0]!.click());
    // The widget's popover opened inside its row, and the dots menu around it stayed open.
    expect(row.textContent).toContain("Layout, grouping and sort.");
    expect(focusableButtons(container, "import")).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
  }
});
