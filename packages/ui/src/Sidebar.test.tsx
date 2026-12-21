import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, type TestDom } from "../tests/helpers/dom";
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
  const panel = dom.screen.getByRole("dialog", { name: "Navigation" });
  const first = dom.screen.getByRole("button", { name: "Shelf" });
  const last = dom.screen.getByRole("button", { name: "Settings" });
  // The panel takes focus on open, so a phone's keyboard does not rise for a leading field.
  expect(dom.document.activeElement).toBe(panel);
  expect(dom.document.body.style.overflow).toBe("hidden");

  // Shift+Tab from the panel goes to its last control, never to the page
  // behind the scrim (46a77fc6). Unless the trap consumes the key, the
  // user's Tab moves focus on by document order itself: to "Page behind"
  // here, and back to it from the last control below.
  await dom.user.tab({ shift: true });
  expect(dom.document.activeElement).toBe(last);

  await dom.user.tab();
  expect(dom.document.activeElement).toBe(first);

  await dom.user.tab({ shift: true });
  expect(dom.document.activeElement).toBe(last);
});

test("a closed Sidebar is out of the tab order and traps nothing", async () => {
  const noop = () => {};
  await dom.render(
    <Sidebar open={false} onClose={noop} label="Navigation">
      <button type="button">Shelf</button>
    </Sidebar>,
  );
  // Out of the accessibility tree, so it has no name to find it by.
  expect(dom.screen.queryByRole("dialog")).toBeNull();
  const panel = dom.screen.getByRole("dialog", { hidden: true });
  expect(panel.hasAttribute("inert")).toBe(true);
  expect(panel.getAttribute("aria-hidden")).toBe("true");
  // Neither jsdom nor user-event honours `inert`, so where focus lands says
  // nothing here; what matters is that no trap consumes the key.
  const consumed: boolean[] = [];
  dom.window.addEventListener("keydown", (event) => {
    if (event.key === "Tab") consumed.push(event.defaultPrevented);
  });
  await dom.user.tab({ shift: true });
  expect(consumed).toEqual([false]);
});
