import { afterEach, beforeEach, expect, test } from "bun:test";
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

const box = (name: string) => dom.screen.getByRole<HTMLInputElement>("checkbox", { name });

test("toggling reports the whole selection in option order, each value once", async () => {
  const changes: number[][] = [];
  await dom.render(
    <CheckboxGroup label="Days" value={[5, 5]} options={options} onChange={(next) => changes.push(next)} />,
  );
  expect(dom.screen.getByRole("group", { name: "Days" })).toBeDefined();
  expect(options.map(({ label }) => box(label).checked)).toEqual([false, false, true]);
  await dom.user.click(box("Mon"));
  await dom.user.click(box("Fri"));
  expect(changes).toEqual([[1, 5], []]);
});

test("the error describes the whole group and replaces the helper text", async () => {
  await dom.render(
    <CheckboxGroup label="Days" value={[]} options={options} helperText="Pick days." onChange={() => {}} />,
  );
  const group = dom.screen.getByRole("group", { name: "Days", description: "Pick days." });
  expect(group.hasAttribute("aria-invalid")).toBe(false);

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
  expect(dom.screen.getByRole("group", { name: "Days", description: "Choose one." })).toBe(group);
  expect(group.getAttribute("aria-invalid")).toBe("true");
  expect(group.textContent).not.toContain("Pick days.");
});

test("a disabled group disables every box", async () => {
  await dom.render(<CheckboxGroup ariaLabel="Days" value={[1]} options={options} disabled onChange={() => {}} />);
  expect(dom.screen.getByRole("group", { name: "Days" })).toBeDefined();
  expect(options.every(({ label }) => box(label).matches(":disabled"))).toBe(true);
});
