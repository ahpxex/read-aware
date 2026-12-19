import { expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { act, type MouseEvent as ReactMouseEvent } from "react";
import { createRoot } from "react-dom/client";
import { useActiveBar } from "./useActiveBar";

const days = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

/**
 * A click at `clientX` on a chart surface spanning 100 to 244px: with the
 * shared 2px margins, a 140px plot of 20px columns. The chart state recharts
 * hands the handler is empty, as on the first tap of a touch screen, where
 * its tooltip state has not caught up with the pointer yet.
 */
function tapAt(onChartClick: (state: unknown, event: ReactMouseEvent<Element>) => void, clientX: number) {
  const currentTarget = { getBoundingClientRect: () => ({ left: 100, width: 144, top: 0, height: 80 }) };
  onChartClick({}, { clientX, currentTarget } as unknown as ReactMouseEvent<Element>);
}

test("the ink lands on the tapped bar at the first tap, and a second tap on it keeps it there", async () => {
  const dom = new JSDOM("<div id='root'></div>", { url: "http://localhost" });
  const values = { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true };
  const saved = new Map(Object.keys(values).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  for (const [key, value] of Object.entries(values))
    Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
  const root = createRoot(dom.window.document.getElementById("root")!);
  let bars: ReturnType<typeof useActiveBar> | undefined;
  function Probe() {
    bars = useActiveBar(days);
    return null;
  }
  // Which bar is inked, with "sun" as the chart's default (today).
  const inked = () => days.filter((day) => bars!.isEmphasized(day, day === "sun"));
  try {
    await act(async () => root.render(<Probe />));
    expect(inked()).toEqual(["sun"]);

    // Wednesday's column: 142 to 162.
    await act(async () => tapAt(bars!.onChartClick, 150));
    expect(inked()).toEqual(["wed"]);

    // Tapping the inked bar again does not hand the ink back to the default.
    await act(async () => tapAt(bars!.onChartClick, 155));
    expect(inked()).toEqual(["wed"]);

    await act(async () => tapAt(bars!.onChartClick, 230));
    expect(inked()).toEqual(["sun"]);
    await act(async () => tapAt(bars!.onChartClick, 103));
    expect(inked()).toEqual(["mon"]);
  } finally {
    await act(async () => root.unmount());
    for (const [key, descriptor] of saved)
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    dom.window.close();
  }
});
