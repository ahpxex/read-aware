import { afterEach, beforeEach, expect, test } from "bun:test";
import { useState } from "react";
import { click, installDom, type TestDom } from "../tests/helpers/dom";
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
  const toggle = dom.document.querySelector<HTMLElement>("[role=switch]")!;
  const labelId = toggle.getAttribute("aria-labelledby");
  expect(labelId).not.toBeNull();
  const label = dom.document.getElementById(labelId!)!;
  expect(label.textContent).toBe("Show page numbers");
  expect(toggle.getAttribute("aria-checked")).toBe("false");

  await click(label);
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  await click(toggle);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
});

test("a Toggle without a visible label takes its name from aria-label", async () => {
  await dom.render(<Toggle aria-label="Sync" checked onChange={() => {}} />);
  const toggle = dom.document.querySelector<HTMLElement>("[role=switch]")!;
  expect(toggle.getAttribute("aria-label")).toBe("Sync");
  expect(toggle.hasAttribute("aria-labelledby")).toBe(false);
});
