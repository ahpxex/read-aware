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
  const trigger = dom.document.querySelector("button")!;
  const tooltip = dom.document.querySelector("[role=tooltip]")!;
  expect(tooltip.id).not.toBe("");
  expect(trigger.getAttribute("aria-describedby")).toBe(tooltip.id);
  expect(tooltip.textContent).toBe("Add a bookmark");
});

test("a Tag's remove button is named for its tag", async () => {
  await dom.render(<Tag onRemove={() => {}}>Fiction</Tag>);
  expect(dom.document.querySelector("button")!.getAttribute("aria-label")).toBe("Remove Fiction");
});

test("a Progress without a label still has an accessible name", async () => {
  await dom.render(
    <>
      <Progress value={40} />
      <Progress value={40} label="Import" />
    </>,
  );
  const bars = [...dom.document.querySelectorAll("[role=progressbar]")];
  expect(bars.map((bar) => bar.getAttribute("aria-label"))).toEqual(["Progress", "Import"]);
  expect(bars[0].getAttribute("aria-valuenow")).toBe("40");
});
