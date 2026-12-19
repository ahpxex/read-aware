import { afterEach, beforeEach, expect, test } from "bun:test";
import { click, installDom, type TestDom } from "../tests/helpers/dom";
import { Accordion } from "./Accordion";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

test("a collapsed Accordion panel stays out of the tab order and the accessibility tree", async () => {
  // Collapsing animates the grid row to zero instead of setting `hidden`
  // (b1516168), so the panel is still in the DOM: inert and aria-hidden are
  // what keep its controls unreachable.
  await dom.render(
    <Accordion
      items={[
        { label: "Fonts", content: <button type="button">Import font</button> },
        { label: "Layout", content: <button type="button">Reset layout</button> },
      ]}
    />,
  );
  const triggers = [...dom.document.querySelectorAll<HTMLElement>("button[aria-controls]")];
  const panelOf = (trigger: HTMLElement) => dom.document.getElementById(trigger.getAttribute("aria-controls")!)!;
  const state = () =>
    triggers.map((trigger) => [
      trigger.getAttribute("aria-expanded"),
      panelOf(trigger).getAttribute("aria-hidden"),
      panelOf(trigger).hasAttribute("inert"),
    ]);
  expect(state()).toEqual([
    ["false", "true", true],
    ["false", "true", true],
  ]);
  expect(panelOf(triggers[0]).getAttribute("aria-labelledby")).toBe(triggers[0].id);

  await click(triggers[0]);
  expect(state()).toEqual([
    ["true", "false", false],
    ["false", "true", true],
  ]);
  // Single mode: opening another closes the first.
  await click(triggers[1]);
  expect(state()).toEqual([
    ["false", "true", true],
    ["true", "false", false],
  ]);
});
