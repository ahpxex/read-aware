import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, type TestDom } from "../tests/helpers/dom";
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
  const trigger = (name: string) => dom.screen.getByRole("button", { name });
  const triggers = [trigger("Fonts"), trigger("Layout")];
  // A hidden element has no accessible name to query by, so the collapsed
  // panels are taken in order; each one's name is checked once it opens.
  const panels = dom.screen.getAllByRole("region", { hidden: true });
  const state = () =>
    triggers.map((button, i) => [
      button.getAttribute("aria-expanded"),
      panels[i].getAttribute("aria-hidden"),
      panels[i].hasAttribute("inert"),
    ]);
  expect(triggers.map((button) => button.getAttribute("aria-controls"))).toEqual(panels.map((panel) => panel.id));
  expect(state()).toEqual([
    ["false", "true", true],
    ["false", "true", true],
  ]);
  expect(dom.screen.queryByRole("region")).toBeNull();
  expect(dom.screen.queryByRole("button", { name: "Import font" })).toBeNull();

  await dom.user.click(trigger("Fonts"));
  expect(state()).toEqual([
    ["true", "false", false],
    ["false", "true", true],
  ]);
  expect(dom.screen.getByRole("region", { name: "Fonts" })).toBe(panels[0]);
  expect(dom.screen.getByRole("button", { name: "Import font" })).toBeDefined();
  // Single mode: opening another closes the first.
  await dom.user.click(trigger("Layout"));
  expect(state()).toEqual([
    ["false", "true", true],
    ["true", "false", false],
  ]);
  expect(dom.screen.getByRole("region", { name: "Layout" })).toBe(panels[1]);
  expect(dom.screen.queryByRole("button", { name: "Import font" })).toBeNull();
});
