import { afterEach, beforeEach, expect, test } from "bun:test";
import { useState } from "react";
import { installDom, type TestDom } from "../tests/helpers/dom";
import { ChoiceGroup } from "./ChoiceGroup";

let dom: TestDom;
let changes: string[];
beforeEach(() => {
  dom = installDom();
  changes = [];
});
afterEach(() => dom.cleanup());

const options = ["Compact", "Comfortable", "Relaxed"].map((label) => ({ value: label.toLowerCase(), label }));

function Spacing({ start = "comfortable", disabled = false }: { start?: string; disabled?: boolean }) {
  const [value, setValue] = useState(start);
  return (
    <ChoiceGroup
      layout="track"
      label="Line Spacing"
      value={value}
      valueText="1.7"
      disabled={disabled}
      options={options}
      onChange={(next) => {
        changes.push(next);
        setValue(next);
      }}
    />
  );
}

const button = (name: string) => dom.screen.getByRole("button", { name });
const pressed = () => dom.screen.queryAllByRole("button", { pressed: true }).map((choice) => choice.textContent);

/** The line as the page would lay it out, 300px wide from 0: a share is 100px. */
function line() {
  const element = button("Compact").parentElement!.parentElement!;
  element.getBoundingClientRect = () => ({ left: 0, width: 300 }) as DOMRect;
  element.setPointerCapture = () => {};
  return element;
}
const drag = async (from: number, ...to: number[]) => {
  const target = line();
  await dom.user.pointer([
    { keys: "[MouseLeft>]", target, coords: { clientX: from } },
    ...to.map((clientX) => ({ target, coords: { clientX } })),
    { keys: "[/MouseLeft]", target, coords: { clientX: to[to.length - 1] } },
  ]);
};

test("the choices are a named group of pressed buttons, and one is chosen by pressing it", async () => {
  await dom.render(<Spacing />);
  expect(dom.screen.getByRole("group", { name: "Line Spacing" })).toBeDefined();
  expect(pressed()).toEqual(["Comfortable"]);
  await dom.user.click(button("Relaxed"));
  expect(pressed()).toEqual(["Relaxed"]);
  expect(changes).toEqual(["relaxed"]);
});

test("dragging along the line chooses once, on release, and stops at the ends", async () => {
  await dom.render(<Spacing />);
  await drag(150, 90, 40, -30);
  expect(changes).toEqual(["compact"]);
  await drag(50, 150, 250, 420);
  expect(changes).toEqual(["compact", "relaxed"]);
});

test("a drag back to where it began, a hand that shakes, a pull down across the line and a disabled group choose nothing", async () => {
  await dom.render(<Spacing />);
  await drag(150, 250, 150);
  await drag(150, 152);
  await dom.user.pointer([
    { keys: "[MouseLeft>]", target: line(), coords: { clientX: 150, clientY: 0 } },
    { target: line(), coords: { clientX: 156, clientY: 40 } },
    { target: line(), coords: { clientX: 250, clientY: 80 } },
    { keys: "[/MouseLeft]", target: line(), coords: { clientX: 250, clientY: 80 } },
  ]);
  expect(changes).toEqual([]);
  await dom.render(<Spacing key="disabled" disabled />);
  await drag(150, 250);
  expect(changes).toEqual([]);
});

test("a value between the choices is said on the label's line, and no choice is pressed", async () => {
  await dom.render(<Spacing start="" />);
  expect(pressed()).toEqual([]);
  expect(dom.screen.getByText("1.7")).toBeDefined();
  await dom.user.click(button("Compact"));
  expect(dom.screen.queryByText("1.7")).toBeNull();
});
