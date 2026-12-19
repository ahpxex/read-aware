import { afterEach, beforeEach, expect, test } from "bun:test";
import { click, installDom, press, type TestDom } from "../tests/helpers/dom";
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
