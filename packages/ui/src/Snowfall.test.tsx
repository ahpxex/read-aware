import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, type TestDom } from "../tests/helpers/dom";
import { ChristmasTree } from "./ChristmasTree";
import { Snowfall } from "./Snowfall";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

// Snow is hidden from the accessibility tree, so no role or name finds it.
const snow = () => dom.window.document.querySelector("[data-snowfall]");

test("it snows when asked to, afresh each time, and not before", async () => {
  await dom.render(<Snowfall falls={0} />);
  expect(snow()).toBeNull();

  await dom.render(<Snowfall falls={1} />);
  const first = snow();
  expect(first?.getAttribute("aria-hidden")).toBe("true");

  await dom.render(<Snowfall falls={2} />);
  expect(snow()).not.toBeNull();
  expect(snow()).not.toBe(first);
});

test("the tree is a button named for what it does", async () => {
  let presses = 0;
  await dom.render(<ChristmasTree label="Let it snow" onPress={() => presses++} />);
  await dom.user.click(dom.screen.getByRole("button", { name: "Let it snow" }));
  expect(presses).toBe(1);
});
