import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, press, type TestDom } from "../tests/helpers/dom";
import { Tabs } from "./Tabs";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

const items = ["One", "Two", "Three"].map((label) => ({ label, content: <p>{label} panel</p> }));

function tabs() {
  return [...dom.document.querySelectorAll<HTMLElement>("[role=tab]")];
}

function selected() {
  return tabs()
    .filter((tab) => tab.getAttribute("aria-selected") === "true")
    .map((tab) => tab.textContent);
}

test("arrow keys, Home and End move selection and focus along the roving tab strip, wrapping at the ends", async () => {
  await dom.render(<Tabs items={items} ariaLabel="Sections" />);
  // A roving tabindex: only the active tab is in the tab order, so the keys
  // are the only way a keyboard reaches the others.
  expect(tabs().map((tab) => tab.tabIndex)).toEqual([0, -1, -1]);
  tabs()[0].focus();

  await press(dom.document.activeElement!, "ArrowRight");
  expect(selected()).toEqual(["Two"]);
  expect(dom.document.activeElement).toBe(tabs()[1]);
  expect(tabs().map((tab) => tab.tabIndex)).toEqual([-1, 0, -1]);

  await press(dom.document.activeElement!, "End");
  expect(selected()).toEqual(["Three"]);
  expect(dom.document.activeElement).toBe(tabs()[2]);

  await press(dom.document.activeElement!, "ArrowRight");
  expect(selected()).toEqual(["One"]);
  expect(dom.document.activeElement).toBe(tabs()[0]);

  await press(dom.document.activeElement!, "ArrowLeft");
  expect(selected()).toEqual(["Three"]);
  expect(dom.document.activeElement).toBe(tabs()[2]);

  await press(dom.document.activeElement!, "Home");
  expect(selected()).toEqual(["One"]);
  expect(dom.document.activeElement).toBe(tabs()[0]);
  // The panels follow: only the active one is shown.
  const panels = [...dom.document.querySelectorAll<HTMLElement>("[role=tabpanel]")];
  expect(panels.map((panel) => panel.hidden)).toEqual([false, true, true]);
  expect(panels[0].getAttribute("aria-labelledby")).toBe(tabs()[0].id);
});

test("a key the strip does not own is left to the page", async () => {
  await dom.render(<Tabs items={items} ariaLabel="Sections" />);
  tabs()[0].focus();
  const event = await press(tabs()[0], "ArrowDown");
  expect(event.defaultPrevented).toBe(false);
  expect(selected()).toEqual(["One"]);
});
