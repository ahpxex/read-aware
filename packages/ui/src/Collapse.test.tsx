import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, type TestDom } from "../tests/helpers/dom";
import { Collapse } from "./Collapse";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

// Collapse is a bare wrapper with no role or name of its own (callers such as
// Accordion add them), so the test id is the only handle on it.
const panel = () => dom.screen.getByTestId("panel");
const state = () => [panel().getAttribute("aria-hidden"), panel().hasAttribute("inert"), panel().textContent];

test("a closed panel keeps its content but out of reach; opening hands it back", async () => {
  await dom.render(
    <Collapse data-testid="panel" open={false}>
      <button type="button">Inside</button>
    </Collapse>,
  );
  expect(state()).toEqual(["true", true, "Inside"]);
  expect(dom.screen.queryByRole("button", { name: "Inside" })).toBeNull();

  await dom.render(
    <Collapse data-testid="panel" open>
      <button type="button">Inside</button>
    </Collapse>,
  );
  expect(state()).toEqual(["false", false, "Inside"]);
  expect(dom.screen.getByRole("button", { name: "Inside" })).toBeDefined();
});

test("a lazy panel mounts its content on first opening and keeps it so closing can animate", async () => {
  const render = (open: boolean) =>
    dom.render(
      <Collapse data-testid="panel" open={open} lazy>
        <span>Trace</span>
      </Collapse>,
    );
  await render(false);
  expect(state()).toEqual(["true", true, ""]);
  await render(true);
  expect(state()).toEqual(["false", false, "Trace"]);
  await render(false);
  expect(state()).toEqual(["true", true, "Trace"]);
});
