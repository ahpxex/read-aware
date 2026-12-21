import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, type TestDom } from "../tests/helpers/dom";
import { DateField } from "./DateField";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

const combobox = (part: string) => dom.screen.getByRole("combobox", { name: `Date — ${part}` });

/** Opens one dropdown and returns the labels it offers. */
async function offered(part: string): Promise<string[]> {
  await dom.user.click(combobox(part));
  const labels = dom.screen.getAllByRole("option").map((option) => option.textContent ?? "");
  await dom.user.click(combobox(part));
  return labels;
}

async function pick(part: string, label: string) {
  await dom.user.click(combobox(part));
  await dom.user.click(dom.screen.getByRole("option", { name: label }));
}

test("the three dropdowns are named from the shared copy unless a caller names them", async () => {
  await dom.render(<DateField label="Date" value="2027-03-14" locale="en-US" />);
  expect(dom.screen.getAllByRole("combobox")).toEqual([combobox("Month"), combobox("Day"), combobox("Year")]);
  await dom.render(<DateField label="Date" value="2027-03-14" locale="en-US" yearLabel="Jahr" />);
  expect(combobox("Jahr")).toBeDefined();
});

test("min and max bound the years and leave out months and days outside them", async () => {
  await dom.render(
    <DateField label="Date" value="2027-03-20" locale="en-US" min="2027-03-14" max="2028-06-30" onChange={() => {}} />,
  );
  expect(await offered("Year")).toEqual(["2027", "2028"]);
  expect(await offered("Month")).toEqual([
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
  ]);
  expect((await offered("Day"))[0]).toBe("14");

  await dom.render(
    <DateField label="Date" value="2028-06-02" locale="en-US" min="2027-03-14" max="2028-06-30" onChange={() => {}} />,
  );
  const months = await offered("Month");
  expect(months[months.length - 1]).toBe("June");
  const days = await offered("Day");
  expect(days[days.length - 1]).toBe("30");
});

test("a stored date outside the bounds still reads as itself", async () => {
  await dom.render(<DateField label="Date" value="2027-01-05" locale="en-US" min="2027-03-14" onChange={() => {}} />);
  expect(combobox("Month").textContent).toContain("January");
  expect(combobox("Day").textContent).toContain("5");
  expect((await offered("Month"))[0]).toBe("January");
});

test("a pick that would land outside the bounds clamps to the nearer bound", async () => {
  const picked: string[] = [];
  const field = (value: string) => (
    <DateField
      label="Date"
      value={value}
      locale="en-US"
      min="2027-03-14"
      max="2028-06-30"
      onChange={(next) => picked.push(next)}
    />
  );
  await dom.render(field("2028-01-10"));
  await pick("Year", "2027");
  await dom.render(field("2027-11-20"));
  await pick("Year", "2028");
  await dom.render(field("2027-05-31"));
  await pick("Month", "June");
  expect(picked).toEqual(["2027-03-14", "2028-06-30", "2027-06-30"]);
});
