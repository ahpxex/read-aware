import { afterEach, beforeEach, expect, test } from "bun:test";
import { click, installDom, placeAt, press, type TestDom } from "../tests/helpers/dom";
import { DropdownMenu } from "./DropdownMenu";
import { Select } from "./Select";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

const noop = () => {};

function menu() {
  return dom.document.querySelector<HTMLElement>("[role=menu]");
}

test("a press in body-portaled floating UI opened from the menu leaves the menu open", async () => {
  // Floating UI opened from a menu item (here a Select's listbox) portals to
  // <body>; the menu's outside-press check must count it as inside (b9388f40).
  const picked: string[] = [];
  await dom.render(
    <>
      <DropdownMenu trigger={<span>Actions</span>} items={[{ label: "Rename", onClick: noop }]} />
      <Select
        label="Shelf"
        options={[
          { label: "Reading", value: "reading" },
          { label: "Finished", value: "finished" },
        ]}
        defaultValue="reading"
        onChange={(value) => picked.push(value)}
      />
    </>,
  );
  await click(dom.document.querySelector("button[aria-haspopup=menu]")!);
  expect(menu()).not.toBeNull();
  // Opened from the keyboard, as a menu item would open it: no press lands outside.
  await press(dom.document.querySelector("[role=combobox]")!, "ArrowDown");
  const option = [...dom.document.querySelectorAll("[role=option]")].find((item) => item.textContent === "Finished")!;

  await click(option);
  expect(picked).toEqual(["finished"]);
  expect(menu()).not.toBeNull();

  await click(dom.document.body);
  expect(menu()).toBeNull();
});

test("a menu that does not fit below its trigger flips up, capped to the room above", async () => {
  // A book's action menu on the last row of the shelf ran past the bottom of
  // the window; the menu now flips up as Popover does (066cd691).
  Object.defineProperty(dom.window.HTMLElement.prototype, "scrollHeight", {
    configurable: true,
    get(this: HTMLElement) {
      return this.getAttribute("role") === "menu" ? 200 : 0;
    },
  });
  const items = [{ label: "Rename", onClick: noop }];
  await dom.render(
    <>
      <DropdownMenu className="near-bottom" trigger={<span>Actions</span>} items={items} />
      <DropdownMenu className="pinned" side="bottom" trigger={<span>More</span>} items={items} />
    </>,
  );
  // 768px window: both triggers end 40px above its bottom.
  for (const name of ["near-bottom", "pinned"])
    placeAt(dom.document.querySelector(`.${name}`)!, { top: 700, left: 100, width: 40, height: 28 });

  await click(dom.document.querySelector(".near-bottom > button")!);
  let wrapper = menu()!.parentElement!;
  expect(wrapper.classList.contains("bottom-full")).toBe(true);
  expect(wrapper.style.maxHeight).toBe(`${700 - 16}px`);

  // An explicit side is kept, and the menu scrolls inside the room it has.
  await click(dom.document.querySelector(".pinned > button")!);
  wrapper = menu()!.parentElement!;
  expect(wrapper.classList.contains("top-full")).toBe(true);
  expect(wrapper.style.maxHeight).toBe(`${768 - 728 - 16}px`);
});
