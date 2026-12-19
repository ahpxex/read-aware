import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, createElement, useRef } from "react";
import { createRoot } from "react-dom/client";
import { type DraggableFloat, useDraggableFloat } from "./useDraggableFloat";

// The reader root is full-bleed: the status bar and the system gesture strip
// overlay its top and bottom by the safe-area insets, so a control dragged
// under them is out of reach.
test("a dragged control stops short of the safe-area insets at the top and the bottom", async () => {
  const dom = new JSDOM(
    "<html style='--ra-safe-top: 52px; --ra-safe-bottom: 24px'><body><div id='root'></div></body></html>",
    { url: "http://localhost" },
  );
  const globals = {
    window: dom.window,
    document: dom.window.document,
    localStorage: dom.window.localStorage,
    IS_REACT_ACT_ENVIRONMENT: true,
  };
  const saved = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
  for (const [key, value] of Object.entries(globals))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });

  // A 400×800 reader root at the origin; the control is 100×40, so its
  // half-height (20) is under the 24px edge margin and the margin decides.
  const HEIGHT = 800;
  let float!: DraggableFloat;
  function Harness() {
    const containerRef = useRef<HTMLDivElement | null>(null);
    float = useDraggableFloat({ containerRef, controlId: "safe-area-test" });
    return createElement(
      "div",
      {
        ref: (node: HTMLDivElement | null) => {
          containerRef.current = node;
          if (node) node.getBoundingClientRect = () => ({ left: 0, top: 0, width: 400, height: HEIGHT }) as DOMRect;
        },
      },
      createElement("div", { "data-ra-float": "", id: "control" }),
    );
  }
  const root = createRoot(dom.window.document.getElementById("root")!);
  const control = () => dom.window.document.getElementById("control")!;
  const centerY = () => (float.position?.y ?? Number.NaN) * HEIGHT;

  function pointer(type: string, clientX: number, clientY: number) {
    const event = new dom.window.MouseEvent(type, { clientX, clientY, cancelable: true });
    Object.defineProperty(event, "pointerId", { value: 1 });
    dom.window.dispatchEvent(event);
  }
  function drag(toY: number) {
    // Grab the control at its current center, then drag it to `toY`.
    const y = float.position ? centerY() : 400;
    control().getBoundingClientRect = () => ({ left: 150, top: y - 20, width: 100, height: 40 }) as DOMRect;
    act(() =>
      float.handleProps.onPointerDown({
        isPrimary: true,
        pointerType: "touch",
        button: 0,
        pointerId: 1,
        clientX: 200,
        clientY: y,
        currentTarget: control(),
      } as never),
    );
    act(() => {
      pointer("pointermove", 200, y + (toY > y ? 10 : -10));
      pointer("pointermove", 200, toY);
      pointer("pointerup", 200, toY);
    });
  }

  try {
    await act(async () => root.render(createElement(Harness)));
    drag(0);
    // The top inset (52) plus the edge margin (24).
    expect(centerY()).toBe(76);
    drag(HEIGHT);
    // The bottom inset (24) plus the edge margin (24).
    expect(centerY()).toBe(HEIGHT - 48);
    await act(async () => root.unmount());
  } finally {
    for (const [key, descriptor] of saved) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
    dom.window.close();
  }
});
