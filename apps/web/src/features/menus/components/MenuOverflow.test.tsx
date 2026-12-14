import { afterAll, beforeAll, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { initI18n } from "../../../i18n";
import { MenuOverflow, type MenuOverflowAction } from "./MenuOverflow";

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

async function openMenu(entries: MenuOverflowAction[], fixedEntries: MenuOverflowAction[]) {
  const container = dom.window.document.getElementById("root")!;
  let root!: Root;
  await act(async () => {
    root = createRoot(container);
    root.render(createElement(MenuOverflow, { entries, fixedEntries }));
  });
  const trigger = container.querySelector("button[aria-label='More']") as HTMLElement | null;
  if (trigger) await act(async () => trigger.click());
  return { container, root, trigger };
}

/** The menu's rows in order, a divider shown as "—". */
function rows(container: Element) {
  return [...container.querySelectorAll("ul > li")].map((item) =>
    item.querySelector("hr") ? "—" : (item.textContent?.trim() ?? ""),
  );
}

test("fixed commands follow the arranged items, set apart by a divider", async () => {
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

test("with nothing arranged, the menu still holds the fixed commands, without a divider", async () => {
  const { container, root, trigger } = await openMenu([], [action("select"), action("tags")]);
  try {
    expect(trigger).not.toBeNull();
    expect(rows(container)).toEqual(["select", "tags"]);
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
