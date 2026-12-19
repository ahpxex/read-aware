import { afterEach, beforeEach, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { type ProgressScrub, useProgressScrub } from "./useProgressScrub";

// The track: 1000px wide from x=0, so a pointer's clientX / 1000 is the fraction under it.
const TRACK_WIDTH = 1000;
const STEP = 0.01;

let dom: JSDOM;
let root: Root;
let scrub: ProgressScrub;
let seeks: number[];
let saved: (readonly [string, PropertyDescriptor | undefined])[];

function Harness({ fraction }: { fraction: number | null }) {
  scrub = useProgressScrub({
    fraction,
    enabled: true,
    stepFraction: STEP,
    pageStepFraction: 0.1,
    onSeek: (next) => seeks.push(next),
  });
  return null;
}

const render = (fraction: number | null) => act(async () => root.render(createElement(Harness, { fraction })));

const track = {
  getBoundingClientRect: () => ({ left: 0, top: 0, width: TRACK_WIDTH, height: 10 }),
  hasPointerCapture: () => false,
  setPointerCapture: () => {},
  releasePointerCapture: () => {},
};

type PointerHandler = "onPointerDown" | "onPointerMove" | "onPointerUp" | "onPointerEnter";

function pointer(handler: PointerHandler, pointerType: "touch" | "mouse", clientX: number, clientY = 5) {
  const event = { button: 0, pointerId: 1, pointerType, clientX, clientY, currentTarget: track };
  act(() => scrub.handleProps[handler](event as never));
}

function key(name: string) {
  const event = { key: name, shiftKey: false, preventDefault() {}, stopPropagation() {} };
  act(() => scrub.handleProps.onKeyDown(event as never));
}

beforeEach(async () => {
  dom = new JSDOM("<div id='root'></div>", { url: "http://localhost" });
  const globals = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  saved = Object.keys(globals).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);
  for (const [name, value] of Object.entries(globals))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
  seeks = [];
  root = createRoot(dom.window.document.getElementById("root")!);
  await render(0.2);
});

afterEach(async () => {
  await act(async () => root.unmount());
  for (const [name, descriptor] of saved) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
  dom.window.close();
});

// A fingertip aimed at the header's buttons lands on the hairline below them;
// lifting must not jump the book to wherever it landed.
test("a touch tap that never moves is inert: no seek, no drag, no readout", () => {
  pointer("onPointerDown", "touch", 700);
  expect(scrub.dragging).toBe(false);
  pointer("onPointerMove", "touch", 704, 7);
  pointer("onPointerUp", "touch", 704, 7);
  expect(seeks).toEqual([]);
  expect(scrub.dragging).toBe(false);
  expect(scrub.displayFraction).toBe(0.2);
});

test("a touch that first travels sideways past the slop arms the drag and commits where it lifts", () => {
  pointer("onPointerDown", "touch", 500);
  pointer("onPointerMove", "touch", 507);
  expect(scrub.dragging).toBe(false);
  pointer("onPointerMove", "touch", 520);
  expect(scrub.dragging).toBe(true);
  pointer("onPointerMove", "touch", 600);
  expect(scrub.displayFraction).toBe(0.6);
  pointer("onPointerUp", "touch", 650);
  expect(seeks).toEqual([0.65]);
  // A touch leaves no hover readout behind it.
  expect(scrub.pointerFraction).toBeNull();
});

test("a touch whose first decisive movement is vertical is a swipe, and stays dead if it wanders sideways", () => {
  pointer("onPointerDown", "touch", 500, 5);
  pointer("onPointerMove", "touch", 503, 40);
  pointer("onPointerMove", "touch", 700, 40);
  expect(scrub.dragging).toBe(false);
  pointer("onPointerUp", "touch", 700, 40);
  expect(seeks).toEqual([]);
});

test("a mouse click still seeks at once", () => {
  pointer("onPointerDown", "mouse", 300);
  expect(scrub.dragging).toBe(true);
  pointer("onPointerUp", "mouse", 300);
  expect(seeks).toEqual([0.3]);
});

// Letting go must not snap the bar back to the position the reader is still on
// and then jump forward once the seek lands.
test("a committed jump holds the bar at its target until the engine reports moving", async () => {
  pointer("onPointerDown", "mouse", 800);
  pointer("onPointerUp", "mouse", 800);
  expect(scrub.dragging).toBe(false);
  expect(scrub.displayFraction).toBe(0.8);
  // A re-render with the engine still where it was keeps the target.
  await render(0.2);
  expect(scrub.displayFraction).toBe(0.8);
  // The engine arrives: its own position is the truth again.
  await render(0.79);
  expect(scrub.displayFraction).toBe(0.79);
});

test("arrow presses before the engine moves step from the pending destination", async () => {
  key("ArrowRight");
  key("ArrowRight");
  key("ArrowRight");
  expect(seeks.map((value) => Number(value.toFixed(6)))).toEqual([0.21, 0.22, 0.23]);
  expect(Number(scrub.displayFraction?.toFixed(6))).toBe(0.23);
  await render(0.23);
  key("ArrowLeft");
  expect(Number(seeks.at(-1)?.toFixed(6))).toBe(0.22);
});
