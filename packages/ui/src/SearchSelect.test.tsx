import { afterEach, beforeEach, expect, test } from "bun:test";
import { click, installDom, placeAt, wait, type TestDom } from "../tests/helpers/dom";
import { SearchSelect } from "./SearchSelect";

let dom: TestDom;
beforeEach(() => {
  dom = installDom({ width: 400, height: 800 });
});
afterEach(() => dom.cleanup());

test("an on-screen keyboard covering the trigger keeps the picker open; a scroll that hides the trigger closes it", async () => {
  await dom.render(
    <div id="scroller" style={{ overflow: "auto" }}>
      <SearchSelect
        label="Model"
        value="a"
        options={[
          { value: "a", label: "Model A" },
          { value: "b", label: "Model B" },
        ]}
        onChange={() => {}}
        searchLabel="Search models"
        emptyText="No models"
      />
    </div>,
  );
  const scroller = dom.document.getElementById("scroller")!;
  placeAt(scroller, { top: 0, left: 0, width: 400, height: 800 });
  Object.defineProperties(scroller, {
    clientWidth: { configurable: true, value: 400 },
    clientHeight: { configurable: true, value: 800 },
  });
  const trigger = dom.document.querySelector<HTMLElement>("button[aria-haspopup=dialog]")!;
  placeAt(trigger, { top: 600, left: 16, width: 368, height: 32 });
  const picker = () => dom.document.querySelector("[role=dialog][aria-label=Model]");
  const scrolledIntoView: unknown[] = [];
  trigger.scrollIntoView = (options?: boolean | ScrollIntoViewOptions) => {
    scrolledIntoView.push(options);
  };

  await click(trigger);
  await wait(30);
  expect(picker()).not.toBeNull();

  // Focusing the search field raises Android's keyboard: the viewport
  // shrinks over the trigger. Closing here also dropped the keyboard
  // (8128832f); the picker stays and the trigger is brought back into view.
  Object.defineProperty(dom.window, "innerHeight", { configurable: true, value: 420 });
  Object.defineProperty(dom.document.documentElement, "clientHeight", { configurable: true, value: 420 });
  dom.window.dispatchEvent(new dom.window.Event("resize"));
  await wait(30);
  expect(picker()).not.toBeNull();
  expect(scrolledIntoView).toContainEqual({ block: "nearest", inline: "nearest" });

  // Scrolling while the trigger is still visible leaves the picker open.
  placeAt(trigger, { top: 200, left: 16, width: 368, height: 32 });
  scroller.dispatchEvent(new dom.window.Event("scroll"));
  await wait(30);
  expect(picker()).not.toBeNull();

  // A scroll that carries the trigger out of its scroller detaches the panel: it closes.
  placeAt(trigger, { top: -60, left: 16, width: 368, height: 32 });
  scroller.dispatchEvent(new dom.window.Event("scroll"));
  await wait(30);
  expect(picker()).toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});
