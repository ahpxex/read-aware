import { afterEach, beforeEach, expect, test } from "bun:test";
import { createRef } from "react";
import { installDom, placeAt, type TestDom } from "../tests/helpers/dom";
import { DropdownMenu } from "./DropdownMenu";
import { Select } from "./Select";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

const noop = () => {};

function menu() {
  return dom.screen.queryByRole("menu");
}

function menuItem(name: string) {
  return dom.screen.getByRole("menuitem", { name });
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
  await dom.user.click(dom.screen.getByRole("button", { name: "Actions" }));
  expect(menu()).not.toBeNull();
  // Opened from the keyboard, as a menu item would open it: no press lands
  // outside. Focus is moved there directly, since a click or Tab would close the menu.
  dom.screen.getByRole("combobox", { name: "Shelf" }).focus();
  await dom.user.keyboard("{ArrowDown}");

  await dom.user.click(dom.screen.getByRole("option", { name: "Finished" }));
  expect(picked).toEqual(["finished"]);
  expect(menu()).not.toBeNull();

  await dom.user.click(dom.document.body);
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
      <DropdownMenu trigger={<span>Actions</span>} items={items} />
      <DropdownMenu side="bottom" trigger={<span>More</span>} items={items} />
    </>,
  );
  const nearBottom = dom.screen.getByRole("button", { name: "Actions" });
  const pinned = dom.screen.getByRole("button", { name: "More" });
  // 768px window: both triggers end 40px above its bottom. The menu measures
  // the wrapper around its trigger, which has no role of its own.
  for (const trigger of [nearBottom, pinned])
    placeAt(trigger.parentElement!, { top: 700, left: 100, width: 40, height: 28 });

  await dom.user.click(nearBottom);
  let wrapper = menu()!.parentElement!;
  expect(wrapper.classList.contains("bottom-full")).toBe(true);
  expect(wrapper.style.maxHeight).toBe(`${700 - 16}px`);

  // An explicit side is kept, and the menu scrolls inside the room it has.
  await dom.user.click(pinned);
  wrapper = menu()!.parentElement!;
  expect(wrapper.classList.contains("top-full")).toBe(true);
  expect(wrapper.style.maxHeight).toBe(`${768 - 728 - 16}px`);
});

test("the keyboard opens the menu, moves a roving focus over its enabled items, and Escape returns focus to the trigger", async () => {
  const chosen: string[] = [];
  const item = (label: string, disabled = false) => ({ label, disabled, onClick: () => chosen.push(label) });
  await dom.render(
    <DropdownMenu
      trigger={<span>Actions</span>}
      triggerLabel="Book actions"
      items={[item("Open"), item("Rename"), item("Export", true), item("Remove")]}
    />,
  );
  const trigger = dom.screen.getByRole("button", { name: "Book actions" });
  expect(trigger.tagName).toBe("BUTTON");
  expect(trigger.getAttribute("aria-haspopup")).toBe("menu");
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  await dom.user.tab();
  expect(dom.document.activeElement).toBe(trigger);

  // Whether the page saw each key as consumed: Escape must not also reach a
  // dialog or page handler behind the menu.
  const consumed: boolean[] = [];
  dom.window.addEventListener("keydown", (event) => consumed.push(event.defaultPrevented));
  const focused = () => dom.document.activeElement;
  const tabStops = () =>
    dom.screen
      .getAllByRole("menuitem")
      .filter((el) => el.tabIndex === 0)
      .map((el) => el.textContent);

  await dom.user.keyboard("{ArrowDown}");
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(trigger.getAttribute("aria-controls")).toBe(menu()!.id);
  expect(focused()).toBe(menuItem("Open"));
  expect(tabStops()).toEqual(["Open"]);

  await dom.user.keyboard("{ArrowDown}");
  expect(focused()).toBe(menuItem("Rename"));
  // The disabled item is skipped.
  await dom.user.keyboard("{ArrowDown}");
  expect(focused()).toBe(menuItem("Remove"));
  await dom.user.keyboard("{ArrowDown}");
  expect(focused()).toBe(menuItem("Open"));
  await dom.user.keyboard("{ArrowUp}");
  expect(focused()).toBe(menuItem("Remove"));
  await dom.user.keyboard("{Home}");
  expect(focused()).toBe(menuItem("Open"));
  await dom.user.keyboard("{End}");
  expect(focused()).toBe(menuItem("Remove"));
  expect(tabStops()).toEqual(["Remove"]);

  consumed.length = 0;
  await dom.user.keyboard("{Escape}");
  expect(consumed).toEqual([true]);
  expect(menu()).toBeNull();
  expect(trigger.getAttribute("aria-expanded")).toBe("false");
  expect(dom.document.activeElement).toBe(trigger);
  expect(chosen).toEqual([]);

  // ArrowUp opens on the last item; choosing an item runs it, closes and refocuses the trigger.
  await dom.user.keyboard("{ArrowUp}");
  expect(focused()).toBe(menuItem("Remove"));
  await dom.user.click(menuItem("Remove"));
  expect(chosen).toEqual(["Remove"]);
  expect(menu()).toBeNull();
  expect(dom.document.activeElement).toBe(trigger);
});

test("an item's trigger can carry a tooltip, a drag source and a ref, and keeps owning its menu state", async () => {
  // An arrangeable item in Settings → Customize: an icon button whose menu
  // holds its moves, which can also be dragged, and which gets focus back
  // after a move re-renders it elsewhere.
  const dragged: string[] = [];
  const triggerRef = createRef<HTMLButtonElement>();
  await dom.render(
    <DropdownMenu
      trigger={<span aria-hidden="true">S</span>}
      triggerLabel="Search"
      triggerTooltip="Search · Built in"
      triggerClassName="w-full"
      triggerRef={triggerRef}
      triggerProps={{ draggable: true, onDragStart: () => dragged.push("Search") }}
      items={[{ label: "Move right", onClick: noop }]}
    />,
  );
  const trigger = dom.screen.getByRole("button", { name: "Search" });
  expect<HTMLElement | null>(triggerRef.current).toBe(trigger);
  expect(trigger.classList.contains("w-full")).toBe(true);
  // The visible tooltip replaces the native title, and describes the button.
  expect(trigger.getAttribute("title")).toBeNull();
  expect(dom.screen.getByRole("tooltip", { hidden: true }).textContent).toBe("Search · Built in");
  expect(trigger.getAttribute("aria-describedby")).toBe(dom.screen.getByRole("tooltip", { hidden: true }).id);

  expect(trigger.getAttribute("draggable")).toBe("true");
  trigger.dispatchEvent(new dom.window.Event("dragstart", { bubbles: true }));
  expect(dragged).toEqual(["Search"]);

  await dom.user.click(trigger);
  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(menuItem("Move right")).toBeDefined();
});

test("choosing from a menu inside a form does not submit the form", async () => {
  // The shelf's batch edit was saved and closed by its fields' own menus.
  const chosen: string[] = [];
  let submitted = 0;
  await dom.render(
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submitted += 1;
      }}
    >
      <DropdownMenu trigger={<span>Actions</span>} items={[{ label: "Clear", onClick: () => chosen.push("Clear") }]} />
    </form>,
  );
  await dom.user.click(dom.screen.getByRole("button", { name: "Actions" }));
  await dom.user.click(menuItem("Clear"));
  expect(chosen).toEqual(["Clear"]);
  expect(submitted).toBe(0);
});
