import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import { installDom, type TestDom } from "../tests/helpers/dom";
import { CheckboxGroup } from "./CheckboxGroup";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

const options = [
  { value: 1, label: "Mon" },
  { value: 3, label: "Wed" },
  { value: 5, label: "Fri" },
];

const box = (label: string) =>
  [...dom.document.querySelectorAll<HTMLInputElement>("input[type=checkbox]")].find(
    (input) => dom.document.querySelector(`label[for="${input.id}"]`)?.textContent === label,
  )!;

test("toggling reports the whole selection in option order, each value once", async () => {
  const changes: number[][] = [];
  await dom.render(
    <CheckboxGroup label="Days" value={[5, 5]} options={options} onChange={(next) => changes.push(next)} />,
  );
  expect(dom.document.querySelector("legend")!.textContent).toBe("Days");
  expect(options.map(({ label }) => box(label).checked)).toEqual([false, false, true]);
  await act(async () => box("Mon").click());
  await act(async () => box("Fri").click());
  expect(changes).toEqual([[1, 5], []]);
});

test("the error describes the whole group and replaces the helper text", async () => {
  await dom.render(
    <CheckboxGroup label="Days" value={[]} options={options} helperText="Pick days." onChange={() => {}} />,
  );
  const group = dom.document.querySelector("fieldset")!;
  expect(group.hasAttribute("aria-invalid")).toBe(false);
  expect(dom.document.getElementById(group.getAttribute("aria-describedby")!)!.textContent).toBe("Pick days.");

  await dom.render(
    <CheckboxGroup
      label="Days"
      value={[]}
      options={options}
      helperText="Pick days."
      error="Choose one."
      onChange={() => {}}
    />,
  );
  expect(group.getAttribute("aria-invalid")).toBe("true");
  expect(dom.document.getElementById(group.getAttribute("aria-describedby")!)!.textContent).toBe("Choose one.");
  expect(group.textContent).not.toContain("Pick days.");
});

test("a disabled group disables every box", async () => {
  await dom.render(<CheckboxGroup ariaLabel="Days" value={[1]} options={options} disabled onChange={() => {}} />);
  const group = dom.document.querySelector("fieldset")!;
  expect(group.getAttribute("aria-label")).toBe("Days");
  expect(options.every(({ label }) => box(label).matches(":disabled"))).toBe(true);
});
