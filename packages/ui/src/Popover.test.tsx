import { afterEach, beforeEach, expect, test } from "bun:test";
import { useState } from "react";
import { installDom, type TestDom } from "../tests/helpers/dom";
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
  return dom.screen.getByRole("button", { name: "Appearance" });
}

/** The open panel, named by its trigger; null while closed. */
function panel() {
  return dom.screen.queryByRole("dialog", { name: "Appearance" });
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
  await dom.user.click(trigger());
  await dom.user.click(dom.screen.getByRole("combobox", { name: "Font" }));
  const option = dom.screen.getByRole("option", { name: "Sans" });
  expect(panel()!.contains(option)).toBe(false);

  await dom.user.click(option);
  expect(picked).toEqual(["sans"]);
  expect(panel()).not.toBeNull();
  expect(dom.screen.getByRole("combobox", { name: "Font" }).textContent).toBe("Sans");

  // A press that is really outside still dismisses it.
  await dom.user.click(dom.document.body);
  expect(panel()).toBeNull();
});

test("a header popover right-aligned to a trigger near the left edge is moved to start 8px inside the window", async () => {
  // Right-aligned to a trigger 40px from the window's left edge, a 320px
  // panel started 280px off screen (0d9eef1b).
  const triggerRight = 40;
  const width = 320;
  const proto = dom.window.HTMLElement.prototype;
  const measure = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function (this: HTMLElement) {
    if (!this.querySelector(":scope > [role=dialog]")) return measure.call(this);
    // Where the wrapper is drawn: its natural place, moved by the shift the
    // hook applied through `right`.
    const left = triggerRight - width - (Number.parseFloat(this.style.right) || 0);
    return { left, right: left + width, width, top: 48, bottom: 248, height: 200, x: left, y: 48 } as DOMRect;
  };
  await dom.render(
    <Popover trigger="Aa" triggerLabel="Appearance" align="right">
      <p>Panel</p>
    </Popover>,
  );
  await dom.user.click(trigger());
  const wrapper = panel()!.parentElement!;
  expect(wrapper.getBoundingClientRect().left).toBe(8);
  expect(wrapper.style.right).toBe(`${-(8 - (triggerRight - width))}px`);
});

test("the trigger is a button whose aria-expanded follows the panel, whose aria-controls names it, and which names it", async () => {
  await dom.render(
    <Popover trigger="Aa" triggerLabel="Appearance">
      <p>Panel</p>
    </Popover>,
  );
  expect(trigger().tagName).toBe("BUTTON");
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  expect(trigger().hasAttribute("aria-controls")).toBe(false);

  await dom.user.click(trigger());
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  expect(trigger().getAttribute("aria-controls")).toBe(panel()!.id);
  expect(panel()!.id).not.toBe("");

  // Escape closes it and hands focus back to the trigger.
  await dom.user.click(dom.screen.getByText("Panel"));
  await dom.user.keyboard("{Escape}");
  expect(panel()).toBeNull();
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  expect(dom.document.activeElement).toBe(trigger());
});
