import { afterEach, beforeEach, expect, test } from "bun:test";
import { fireEvent } from "@testing-library/react/pure";
import { installDom, placeAt, wait, type TestDom } from "../tests/helpers/dom";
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
  // Named by its label and the current value.
  const trigger = dom.screen.getByRole("button", { name: "Model Model A" });
  expect(trigger.getAttribute("aria-haspopup")).toBe("dialog");
  placeAt(trigger, { top: 600, left: 16, width: 368, height: 32 });
  const picker = () => dom.screen.queryByRole("dialog", { name: "Model" });
  const scrolledIntoView: unknown[] = [];
  trigger.scrollIntoView = (options?: boolean | ScrollIntoViewOptions) => {
    scrolledIntoView.push(options);
  };

  await dom.user.click(trigger);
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
  // (fireEvent dispatches inside act: a scroll can close the picker synchronously.)
  placeAt(trigger, { top: 200, left: 16, width: 368, height: 32 });
  fireEvent.scroll(scroller);
  await wait(30);
  expect(picker()).not.toBeNull();

  // A scroll that carries the trigger out of its scroller detaches the panel: it closes.
  placeAt(trigger, { top: -60, left: 16, width: 368, height: 32 });
  fireEvent.scroll(scroller);
  await wait(30);
  expect(picker()).toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
});

test("an action inside a row can put the picker away for the question it asks", async () => {
  let asked = false;
  await dom.render(
    <SearchSelect
      label="Font"
      value="a"
      options={[
        {
          value: "a",
          label: "Font A",
          accessory: (close) => (
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                close();
                asked = true;
              }}
            >
              Remove font
            </button>
          ),
        },
      ]}
      onChange={() => {}}
      searchLabel="Search fonts"
      emptyText="No fonts"
    />,
  );
  await dom.user.click(dom.screen.getByRole("button", { name: "Font Font A" }));
  await dom.user.click(await dom.screen.findByRole("button", { name: "Remove font" }));
  expect(asked).toBe(true);
  expect(dom.screen.queryByRole("dialog", { name: "Font" })).toBeNull();
});

test("typing finds a Turkish label whichever i it is written with", async () => {
  await dom.render(
    <SearchSelect
      label="City"
      value="ankara"
      options={[
        { value: "ankara", label: "Ankara" },
        { value: "istanbul", label: "İstanbul" },
        { value: "isparta", label: "Isparta" },
      ]}
      onChange={() => {}}
      searchLabel="Search cities"
      emptyText="No cities"
    />,
  );
  await dom.user.click(dom.screen.getByRole("button", { name: "City Ankara" }));
  await dom.user.type(await dom.screen.findByRole("combobox", { name: "Search cities" }), "is");
  expect(dom.screen.getAllByRole("option").map((option) => option.textContent)).toEqual(["İstanbul", "Isparta"]);
});
