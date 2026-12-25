import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, placeAt, type TestDom } from "../tests/helpers/dom";
import { Select } from "./Select";

let dom: TestDom;
beforeEach(() => {
  dom = installDom({ height: 768 });
});
afterEach(() => dom.cleanup());

const options = [
  { label: "Serif", value: "serif" },
  { label: "Sans", value: "sans" },
];

async function openAt(top: number) {
  await dom.render(<Select label="Font" options={options} defaultValue="serif" />);
  const trigger = dom.screen.getByRole("combobox", { name: "Font" });
  placeAt(trigger, { top, left: 40, width: 200, height: 32 });
  await dom.user.click(trigger);
  const list = dom.screen.getByRole("listbox", { name: "Font" });
  // The positioned portal container around the list: layout only, with no role.
  // Its height is the whole menu's; capping only the list inside let the frame
  // reach past the room, under a turned phone's status bar.
  return { popup: list.closest<HTMLElement>("[data-ui-portal]")! };
}

test("a short list opened above its trigger hangs from the trigger, not from the top of the room", async () => {
  // Placed by its top at trigger − the whole available room, a two-option
  // list floated far above the trigger it belongs to (697200e0).
  const { popup } = await openAt(700);
  expect(popup.style.top).toBe("");
  expect(popup.style.bottom).toBe(`${768 - 700 + 6}px`);
  expect(popup.style.maxHeight).toBe("240px");
});

test("a list with a full menu's room below opens below, its top 6px under the trigger", async () => {
  const { popup } = await openAt(100);
  expect(popup.style.top).toBe(`${100 + 32 + 6}px`);
  expect(popup.style.bottom).toBe("");
});

test("the list keeps a usable height when neither side has much room", async () => {
  Object.defineProperty(dom.window, "innerHeight", { configurable: true, value: 200 });
  const { popup } = await openAt(80);
  expect(popup.style.maxHeight).toBe("96px");
});

test("a title's list is as wide as its options need, from a readable least to the window's edge", async () => {
  await dom.render(<Select variant="title" ariaLabel="Collections" options={options} defaultValue="serif" />);
  const trigger = dom.screen.getByRole("combobox", { name: "Collections" });
  placeAt(trigger, { top: 40, left: 40, width: 90, height: 32 });
  await dom.user.click(trigger);
  const popup = dom.screen.getByRole("listbox", { name: "Collections" }).closest<HTMLElement>("[data-ui-portal]")!;
  expect(popup.style.width).toBe("");
  expect(popup.style.minWidth).toBe("208px");
  expect(Number.parseFloat(popup.style.maxWidth)).toBeLessThanOrEqual(dom.window.innerWidth - 40);
});

test("options of one group are listed under its name, and the keys go through all of them in turn", async () => {
  await dom.render(
    <Select
      ariaLabel="Show"
      defaultValue="all"
      options={[
        { label: "All", value: "all" },
        { label: "Walden", value: "walden", group: "Books" },
        { label: "Pale Fire", value: "pale-fire", group: "Books" },
      ]}
    />,
  );
  const trigger = dom.screen.getByRole("combobox", { name: "Show" });
  await dom.user.click(trigger);
  const books = dom.screen.getByRole("group", { name: "Books" });
  expect([...books.querySelectorAll('[role="option"]')].map((option) => option.textContent)).toEqual([
    "Walden",
    "Pale Fire",
  ]);
  await dom.user.keyboard("{ArrowDown}{ArrowDown}");
  const active = trigger.getAttribute("aria-activedescendant");
  expect(dom.screen.getByRole("option", { name: "Pale Fire" }).id).toBe(active!);
  await dom.user.keyboard("{Enter}");
  expect(trigger.textContent).toContain("Pale Fire");
});
