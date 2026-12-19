import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, press, type TestDom } from "../tests/helpers/dom";
import { Sidebar } from "./Sidebar";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

test("Tab and Shift+Tab wrap inside the open Sidebar, starting from the panel itself", async () => {
  const noop = () => {};
  await dom.render(
    <>
      <button type="button">Page behind</button>
      <Sidebar open onClose={noop} label="Navigation">
        <button type="button">Shelf</button>
        <a href="/stats">Statistics</a>
        <button type="button">Settings</button>
      </Sidebar>
    </>,
  );
  const panel = dom.document.querySelector<HTMLElement>("[role=dialog][aria-label=Navigation]")!;
  const [first, , last] = [...panel.querySelectorAll<HTMLElement>("button, a")];
  // The panel takes focus on open, so a phone's keyboard does not rise for a leading field.
  expect(dom.document.activeElement).toBe(panel);
  expect(dom.document.body.style.overflow).toBe("hidden");

  // Shift+Tab from the panel goes to its last control, never to the page
  // behind the scrim (46a77fc6).
  const back = await press(panel, "Tab", { shiftKey: true });
  expect(back.defaultPrevented).toBe(true);
  expect(dom.document.activeElement).toBe(last);

  const forward = await press(last, "Tab");
  expect(forward.defaultPrevented).toBe(true);
  expect(dom.document.activeElement).toBe(first);

  await press(first, "Tab", { shiftKey: true });
  expect(dom.document.activeElement).toBe(last);
});

test("a closed Sidebar is out of the tab order and traps nothing", async () => {
  const noop = () => {};
  await dom.render(
    <Sidebar open={false} onClose={noop} label="Navigation">
      <button type="button">Shelf</button>
    </Sidebar>,
  );
  const panel = dom.document.querySelector<HTMLElement>("[aria-label=Navigation]")!;
  expect(panel.hasAttribute("inert")).toBe(true);
  expect(panel.getAttribute("aria-hidden")).toBe("true");
  const tab = await press(dom.document.body, "Tab", { shiftKey: true });
  expect(tab.defaultPrevented).toBe(false);
});
