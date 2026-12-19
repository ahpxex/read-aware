import { afterEach, beforeEach, expect, test } from "bun:test";
import { useState } from "react";
import { click, installDom, type TestDom } from "../tests/helpers/dom";
import { Popover } from "./Popover";
import { Select } from "./Select";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

const fonts = [
  { label: "Serif", value: "serif" },
  { label: "Sans", value: "sans" },
];

function trigger() {
  return dom.document.querySelector<HTMLButtonElement>("button[aria-label='Appearance']")!;
}

function panel() {
  return dom.document.querySelector<HTMLElement>("[role=dialog]");
}

test("picking an option in a Select inside the Popover chooses it and leaves the Popover open", async () => {
  // The listbox portals to <body>, outside the Popover's subtree; its
  // outside-press check once took the option's mousedown for a dismissal and
  // closed everything before the option registered (b9388f40).
  const picked: string[] = [];
  function Appearance() {
    const [font, setFont] = useState("serif");
    return (
      <Popover trigger="Aa" triggerLabel="Appearance">
        <Select
          label="Font"
          options={fonts}
          value={font}
          onChange={(value) => {
            picked.push(value);
            setFont(value);
          }}
        />
      </Popover>
    );
  }
  await dom.render(<Appearance />);
  await click(trigger());
  await click(dom.document.querySelector("[role=combobox]")!);
  const option = [...dom.document.querySelectorAll("[role=option]")].find((item) => item.textContent === "Sans")!;
  expect(panel()!.contains(option)).toBe(false);

  await click(option);
  expect(picked).toEqual(["sans"]);
  expect(panel()).not.toBeNull();
  expect(dom.document.querySelector("[role=combobox]")!.textContent).toBe("Sans");

  // A press that is really outside still dismisses it.
  await click(dom.document.body);
  expect(panel()).toBeNull();
});
