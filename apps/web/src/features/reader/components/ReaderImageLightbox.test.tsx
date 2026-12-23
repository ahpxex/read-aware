/**
 * The full-screen viewer for a picture in the book, worked by its toolbar,
 * the keyboard and the pointer. jsdom lays nothing out, so the stage and the
 * picture are given their sizes; what the viewer draws is read from the
 * picture's own transform, which is all it changes.
 */
import { afterEach, beforeEach, expect, spyOn, test, type Mock } from "bun:test";
import { act } from "react";
import { placeAt } from "@read-aware/ui/testing";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { BACK_REQUEST_EVENT, claimBackRequest } from "@/platform/back-navigation";
import { ReaderImageLightbox } from "./ReaderImageLightbox";

let app: AppDom;
let clock: Mock<typeof performance.now>;
let now = 0;
beforeEach(async () => {
  app = await installAppDom();
  // Pointer capture is the browser's; jsdom has none.
  app.window.HTMLElement.prototype.setPointerCapture = () => {};
  now = 1000;
  clock = spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(async () => {
  clock.mockRestore();
  await app.cleanup();
});

const STAGE = { left: 0, top: 0, width: 800, height: 600 };
const pixel = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";

async function open(alt: string | null = "A map of the road") {
  const closed: number[] = [];
  await app.render(<ReaderImageLightbox src={pixel} alt={alt} onClose={() => closed.push(now)} />);
  const image = app.screen.getByRole<HTMLImageElement>(alt === null ? "presentation" : "img");
  const stage = image.parentElement!;
  placeAt(stage, STAGE);
  Object.defineProperties(stage, { clientWidth: { value: STAGE.width }, clientHeight: { value: STAGE.height } });
  Object.defineProperties(image, { naturalWidth: { value: 800 }, naturalHeight: { value: 400 } });
  return { closed, image, stage };
}
const press = (name: string) => app.user.click(app.screen.getByRole("button", { name }));
/** How the picture is drawn: moved, turned and scaled. */
function drawn(image: HTMLElement) {
  const [, x, y, turn, scale] = /translate\((.+)px, (.+)px\) rotate\((.+)deg\) scale\((.+)\)/.exec(
    image.style.transform,
  )!;
  return { x: Number(x), y: Number(y), turn: Number(turn), scale: Number(scale) };
}
const atRest = { x: 0, y: 0, turn: 0, scale: 1 };
async function pointer(target: Element, type: string, x: number, y: number, init: PointerEventInit = {}) {
  const event = new app.window.PointerEvent(type, {
    bubbles: true,
    clientX: x,
    clientY: y,
    pointerId: 1,
    isPrimary: true,
    ...init,
  });
  await act(async () => target.dispatchEvent(event));
}

test("the toolbar zooms in and out between the fit and eight times it", async () => {
  const { image } = await open();
  await press("Zoom in");
  expect(drawn(image).scale).toBeCloseTo(1.5);
  await press("Zoom out");
  expect(drawn(image)).toEqual(atRest);
  await press("Zoom out");
  expect(drawn(image).scale).toBe(1);
  for (let step = 0; step < 8; step++) await press("Zoom in");
  expect(drawn(image).scale).toBe(8);
});

test("the keyboard zooms too, and 0 goes back to the picture as it opened", async () => {
  const { image } = await open();
  // The viewer takes the keyboard from the page when it opens.
  expect(app.document.activeElement).toBe(app.screen.getByRole("dialog", { name: "A map of the road" }));
  await app.user.keyboard("+");
  await app.user.keyboard("=");
  expect(drawn(image).scale).toBeCloseTo(2.25);
  await app.user.keyboard("-");
  expect(drawn(image).scale).toBeCloseTo(1.5);
  await press("Rotate");
  await app.user.keyboard("+");
  await app.user.keyboard("0");
  expect(drawn(image)).toEqual(atRest);
  // Any other key leaves the picture alone.
  await app.user.keyboard("+");
  await app.user.keyboard("a");
  expect(drawn(image).scale).toBeCloseTo(1.5);
});

test("a turned picture shrinks to fit the stage, and upright again fills it", async () => {
  const { image } = await open();
  await press("Rotate");
  // Lying 800 wide in a stage 600 high.
  expect(drawn(image)).toEqual({ x: 0, y: 0, turn: 90, scale: 0.75 });
  await press("Rotate");
  expect(drawn(image)).toEqual({ x: 0, y: 0, turn: 180, scale: 1 });
  await press("Rotate");
  await press("Rotate");
  expect(drawn(image)).toEqual(atRest);
});

test("a double click zooms in on the point clicked, and back out", async () => {
  const { image, stage } = await open();
  const doubleClick = () =>
    act(async () => {
      stage.dispatchEvent(new app.window.MouseEvent("dblclick", { bubbles: true, clientX: 600, clientY: 300 }));
    });
  await doubleClick();
  // The point 200px right of the middle stays where it was.
  expect(drawn(image)).toEqual({ x: -300, y: 0, turn: 0, scale: 2.5 });
  await doubleClick();
  expect(drawn(image)).toEqual(atRest);
});

test("the wheel zooms around the pointer, a trackpad's pinch in finer steps", async () => {
  const { image, stage } = await open();
  const wheel = (deltaY: number, ctrlKey: boolean) =>
    act(async () => {
      stage.dispatchEvent(
        new app.window.WheelEvent("wheel", { bubbles: true, clientX: 500, clientY: 300, deltaY, ctrlKey }),
      );
    });
  await wheel(-100, false);
  const wheeled = drawn(image);
  expect(wheeled.scale).toBeCloseTo(Math.exp(0.2));
  // 100px right of the middle, the content under the pointer has not moved.
  expect((100 - wheeled.x) / wheeled.scale).toBeCloseTo(100);
  await wheel(-10, true);
  expect(drawn(image).scale).toBeCloseTo(Math.exp(0.3));
  await wheel(1000, false);
  expect(drawn(image)).toEqual(atRest);
});

test("a drag moves a zoomed picture and leaves one at its fit alone", async () => {
  const { image, stage } = await open();
  const drag = async () => {
    await pointer(stage, "pointerdown", 400, 300);
    await pointer(stage, "pointermove", 430, 280);
    await pointer(stage, "pointerup", 430, 280);
    // The button is up: the pointer moving on takes nothing with it.
    await pointer(stage, "pointermove", 700, 100);
  };
  await drag();
  expect(drawn(image)).toEqual(atRest);
  await press("Zoom in");
  await drag();
  expect(drawn(image)).toMatchObject({ x: 30, y: -20 });
});

test("two fingers pinch the picture by how far they spread", async () => {
  const { image, stage } = await open();
  await pointer(stage, "pointerdown", 300, 300);
  await pointer(stage, "pointerdown", 500, 300, { pointerId: 2, isPrimary: false });
  await pointer(stage, "pointermove", 200, 300);
  await pointer(stage, "pointermove", 600, 300, { pointerId: 2, isPrimary: false });
  expect(drawn(image).scale).toBeCloseTo(2);
  // One finger lifted, the other pans rather than pinching on.
  await pointer(stage, "pointerup", 600, 300, { pointerId: 2, isPrimary: false });
  const before = drawn(image);
  await pointer(stage, "pointermove", 210, 300);
  expect(drawn(image)).toEqual({ ...before, x: before.x + 10 });
});

test("Escape, the close button and a click beside the picture close it; one on the picture does not", async () => {
  const { closed, image, stage } = await open();
  await app.user.keyboard("{Escape}");
  expect(closed).toHaveLength(1);
  await press("Close image viewer");
  expect(closed).toHaveLength(2);
  now += 1000;
  await app.user.click(image);
  expect(closed).toHaveLength(2);
  await app.user.click(stage);
  expect(closed).toHaveLength(3);
});

test("the second click of the double click that opened it does not close it", async () => {
  const { closed, stage } = await open();
  now += 200;
  await app.user.click(stage);
  expect(closed).toEqual([]);
  now += 200;
  await app.user.click(stage);
  expect(closed).toHaveLength(1);
});

test("dragging a zoomed picture by the empty stage beside it does not close it", async () => {
  const { closed, stage } = await open();
  now += 1000;
  await press("Zoom in");
  await pointer(stage, "pointerdown", 10, 10);
  await pointer(stage, "pointermove", 60, 10);
  await pointer(stage, "pointerup", 60, 10);
  expect(closed).toEqual([]);
});

test("a picture without a description is named for what it is", async () => {
  await open(null);
  expect(app.screen.getByRole("dialog", { name: "Image viewer" })).toBeDefined();
});

test("Android's back closes the viewer, and nothing behind it takes the gesture", async () => {
  const { closed } = await open();
  const back = new app.window.Event(BACK_REQUEST_EVENT, { cancelable: true });
  await act(async () => claimBackRequest(back));
  expect(closed).toHaveLength(1);
  expect(back.defaultPrevented).toBe(true);
});
