import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, type TestDom } from "../tests/helpers/dom";
import { Tabs } from "./Tabs";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

const items = ["One", "Two", "Three"].map((label) => ({ label, content: <p>{label} panel</p> }));

function tabs() {
  return dom.screen.getAllByRole("tab");
}

function tab(name: string) {
  return dom.screen.getByRole("tab", { name });
}

function selected() {
  return dom.screen.getAllByRole("tab", { selected: true }).map((tab) => tab.textContent);
}

test("arrow keys, Home and End move selection and focus along the roving tab strip, wrapping at the ends", async () => {
  await dom.render(<Tabs items={items} ariaLabel="Sections" />);
  expect(dom.screen.getByRole("tablist", { name: "Sections" })).toBeDefined();
  // A roving tabindex: only the active tab is in the tab order, so the keys
  // are the only way a keyboard reaches the others.
  expect(tabs().map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);
  await dom.user.tab();
  expect(dom.document.activeElement).toBe(tab("One"));

  await dom.user.keyboard("{ArrowRight}");
  expect(selected()).toEqual(["Two"]);
  expect(dom.document.activeElement).toBe(tab("Two"));
  expect(tabs().map((tab) => tab.tabIndex)).toEqual([-1, 0, -1]);

  await dom.user.keyboard("{End}");
  expect(selected()).toEqual(["Three"]);
  expect(dom.document.activeElement).toBe(tab("Three"));

  await dom.user.keyboard("{ArrowRight}");
  expect(selected()).toEqual(["One"]);
  expect(dom.document.activeElement).toBe(tab("One"));

  await dom.user.keyboard("{ArrowLeft}");
  expect(selected()).toEqual(["Three"]);
  expect(dom.document.activeElement).toBe(tab("Three"));

  await dom.user.keyboard("{Home}");
  expect(selected()).toEqual(["One"]);
  expect(dom.document.activeElement).toBe(tab("One"));
  // The panels follow: only the active one is shown, named by its tab.
  const panels = dom.screen.getAllByRole("tabpanel", { hidden: true });
  expect(panels.map((panel) => panel.hidden)).toEqual([false, true, true]);
  expect(dom.screen.getAllByRole("tabpanel")).toEqual([panels[0]]);
  expect(dom.screen.getByRole("tabpanel", { name: "One" })).toBe(panels[0]);
});

test("a key the strip does not own is left to the page", async () => {
  await dom.render(<Tabs items={items} ariaLabel="Sections" />);
  await dom.user.tab();
  expect(dom.document.activeElement).toBe(tab("One"));
  // Nothing the page can see changes, so the test reads whether the strip
  // consumed the key (a page scroll or shortcut would still get it).
  const consumed: boolean[] = [];
  dom.window.addEventListener("keydown", (event) => consumed.push(event.defaultPrevented));
  await dom.user.keyboard("{ArrowDown}");
  expect(consumed).toEqual([false]);
  expect(selected()).toEqual(["One"]);
  expect(dom.document.activeElement).toBe(tab("One"));
});
