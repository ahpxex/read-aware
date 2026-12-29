/** The selection drawn over the page where the native one is taken away (iOS). */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installDom, type TestDom } from "@read-aware/ui/testing";
import type { ReaderSelectionState } from "../lib/selection-overlay";
import { ReaderSelectionHighlight } from "./ReaderSelectionHighlight";

let dom: TestDom;
beforeEach(() => {
  dom = installDom();
});
afterEach(() => dom.cleanup());

const selection = (rects: ReaderSelectionState["rects"]): ReaderSelectionState => ({
  anchorRect: null,
  appearance: "selection",
  cfiRange: null,
  chapterHref: null,
  rects,
  text: "The hollow road",
});
/** The boxes drawn: decoration without a role, found by where they are. */
const boxes = () =>
  [...dom.document.querySelectorAll<HTMLElement>("#root [style]")].map(({ style }) => [
    style.left,
    style.top,
    style.width,
    style.height,
  ]);

test("every line of the selection is painted where it lies on the page", async () => {
  await dom.render(
    <ReaderSelectionHighlight
      color="red"
      selection={selection([
        { left: 40, top: 100, width: 300, height: 20 },
        { left: 20, top: 120, width: 80, height: 20 },
      ])}
    />,
  );
  expect(boxes()).toEqual([
    ["40px", "100px", "300px", "20px"],
    ["20px", "120px", "80px", "20px"],
  ]);
});

test("nothing is painted without a selection, or for one with nothing on the page", async () => {
  await dom.render(<ReaderSelectionHighlight color="red" selection={null} />);
  expect(dom.document.getElementById("root")!.childElementCount).toBe(0);
  await dom.render(<ReaderSelectionHighlight color="red" selection={selection([])} />);
  expect(dom.document.getElementById("root")!.childElementCount).toBe(0);
});
