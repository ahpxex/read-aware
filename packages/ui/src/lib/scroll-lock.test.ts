import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, type TestDom } from "../../tests/helpers/dom";
import { lockBodyScroll } from "./scroll-lock";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

test("the page stays locked until the last hold goes, in any order, and then gets its own overflow back", () => {
  const body = dom.document.body;
  body.style.overflow = "auto";
  const settings = lockBodyScroll();
  const confirm = lockBodyScroll();
  expect(body.style.overflow).toBe("hidden");

  settings();
  expect(body.style.overflow).toBe("hidden");
  // Releasing a hold twice does not release another surface's.
  settings();
  expect(body.style.overflow).toBe("hidden");

  confirm();
  expect(body.style.overflow).toBe("auto");

  // The next lock takes the page's overflow as it is then.
  body.style.overflow = "";
  const sidebar = lockBodyScroll();
  sidebar();
  expect(body.style.overflow).toBe("");
});
