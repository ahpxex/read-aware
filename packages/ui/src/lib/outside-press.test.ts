import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, type TestDom } from "../../tests/helpers/dom";
import { isPressInside } from "./outside-press";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

test("a press is inside its surface's subtree, any body-portaled floating UI or a notice, and nowhere else", () => {
  const { document } = dom;
  document.body.innerHTML = `
    <div id="surface"><button id="own">Own</button></div>
    <div data-ui-portal=""><ul><li id="option">Option</li></ul></div>
    <div data-ui-notices=""><button id="undo">Undo</button></div>
    <main id="page"><p id="text">Page</p></main>`;
  const surface = document.getElementById("surface");
  expect(isPressInside(document.getElementById("own"), surface)).toBe(true);
  expect(isPressInside(surface, surface)).toBe(true);
  expect(isPressInside(document.getElementById("option"), surface)).toBe(true);
  expect(isPressInside(document.getElementById("undo"), surface)).toBe(true);
  expect(isPressInside(document.getElementById("text"), surface)).toBe(false);
  expect(isPressInside(document.body, surface)).toBe(false);
  // A surface not mounted yet owns nothing, but portals still count.
  expect(isPressInside(document.getElementById("own"), null)).toBe(false);
  expect(isPressInside(document.getElementById("option"), null)).toBe(true);
  expect(isPressInside(null, surface)).toBe(false);
});
