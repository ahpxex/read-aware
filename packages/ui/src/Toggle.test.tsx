import { afterEach, beforeEach, expect, test } from "bun:test";
import { useState } from "react";
import { installDom, type TestDom } from "../tests/helpers/dom";
import { Toggle } from "./Toggle";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

test("a labelled Toggle is a switch named by its label, and clicking the label toggles it", async () => {
  // The label once pointed at the switch with htmlFor on a span, which names
  // nothing: the switch had no accessible name (78d1283f).
  function Setting() {
    const [on, setOn] = useState(false);
    return <Toggle label="Show page numbers" checked={on} onChange={setOn} />;
  }
  await dom.render(<Setting />);
  const toggle = dom.screen.getByRole("switch", { name: "Show page numbers" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");

  await dom.user.click(dom.screen.getByText("Show page numbers"));
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await dom.user.click(toggle);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
});

test("a Toggle without a visible label takes its name from aria-label", async () => {
  await dom.render(<Toggle aria-label="Sync" checked onChange={() => {}} />);
  const toggle = dom.screen.getByRole("switch", { name: "Sync" });
  expect(toggle.hasAttribute("aria-labelledby")).toBe(false);
});
