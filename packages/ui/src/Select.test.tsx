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
