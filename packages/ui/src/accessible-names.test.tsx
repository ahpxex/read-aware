import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, type TestDom } from "../tests/helpers/dom";
import { Progress } from "./Progress";
import { Tag } from "./Tag";
import { Tooltip } from "./Tooltip";

// Names and descriptions fixed in one pass over the shared controls (2a6a7811).
let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

test("a Tooltip describes its trigger", async () => {
  await dom.render(
    <Tooltip content="Add a bookmark">
      <button type="button">Bookmark</button>
    </Tooltip>,
  );
  const tooltip = dom.screen.getByRole("tooltip", { name: "Add a bookmark" });
  expect(tooltip.id).not.toBe("");
  expect(dom.screen.getByRole("button", { name: "Bookmark", description: "Add a bookmark" })).toBeDefined();
});

test("a Tag's remove button is named for its tag", async () => {
  await dom.render(<Tag onRemove={() => {}}>Fiction</Tag>);
  expect(dom.screen.getByRole("button", { name: "Remove Fiction" })).toBeDefined();
});

test("a Progress without a label still has an accessible name", async () => {
  await dom.render(
    <>
      <Progress value={40} />
      <Progress value={40} label="Import" />
    </>,
  );
  expect(dom.screen.getAllByRole("progressbar")).toEqual([
    dom.screen.getByRole("progressbar", { name: "Progress", value: { now: 40 } }),
    dom.screen.getByRole("progressbar", { name: "Import" }),
  ]);
});
