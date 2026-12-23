import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { ShelfMetrics } from "../lib/shelf-window";
import type { ShelfLayout } from "../lib/shelf-view";

/** How much is rendered above and below the view, in view heights, and when that is renewed. */
const AHEAD = 1.5;
const RENEW_WITHIN = 0.5;

/**
 * What the last shelf of each layout measured. The next one starts from it, so
 * a shelf that comes back has its real height at once, and the scroll offset
 * it is put back to exists.
 */
const measured: Record<ShelfLayout, ShelfMetrics> = {
  grid: { columns: 6, pitch: 296, rowGap: 32, header: 32, sectionGap: 48 },
  list: { columns: 1, pitch: 81, rowGap: 0, header: 32, sectionGap: 32 },
};

/** Reads the geometry off the rendered cards; what is not on screen keeps its last value. */
function measure(shelf: HTMLElement, layout: ShelfLayout): ShelfMetrics {
  const last = measured[layout];
  const next = { ...last };
  const rem = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  // `space-y-12` and `space-y-8` between the sections of a whole shelf (Shelf.tsx).
  next.sectionGap = (layout === "grid" ? 3 : 2) * rem;
  const body = shelf.querySelector<HTMLElement>("[data-shelf-body]");
  if (body) {
    const card =
      layout === "grid" ? body.querySelector<HTMLElement>("[data-shelf-entry] > *") : (body.firstElementChild ?? null);
    const cardHeight = card?.getBoundingClientRect().height ?? 0;
    if (layout === "grid") {
      const style = getComputedStyle(body);
      const columns = style.gridTemplateColumns.split(" ").filter((track) => track.endsWith("px")).length;
      if (columns > 0) next.columns = columns;
      next.rowGap = Number.parseFloat(style.rowGap) || last.rowGap;
    }
    if (cardHeight > 0) next.pitch = cardHeight + next.rowGap;
  }
  const label = shelf.querySelector<HTMLElement>("[data-shelf-label]");
  const labelled = label?.parentElement?.querySelector<HTMLElement>("[data-shelf-body]");
  if (label && labelled) next.header = labelled.getBoundingClientRect().top - label.getBoundingClientRect().top;
  const same = (Object.keys(next) as (keyof ShelfMetrics)[]).every((key) => Math.abs(next[key] - last[key]) < 0.05);
  if (!same) measured[layout] = next;
  return measured[layout];
}

export type ShelfWindow = { metrics: ShelfMetrics; from: number; to: number };

/**
 * The part of a long shelf worth rendering, kept current while the reader
 * scrolls the surface the shelf is on (the nearest `.ra-scrollarea`). Null
 * when the shelf is to be rendered whole.
 */
export function useShelfWindow(
  shelf: RefObject<HTMLElement | null>,
  layout: ShelfLayout,
  enabled: boolean,
): ShelfWindow | null {
  const [range, setRange] = useState(() => ({
    from: 0,
    to: typeof window === "undefined" ? 0 : window.innerHeight * AHEAD,
  }));
  const [metrics, setMetrics] = useState(measured[layout]);
  const [hosted, setHosted] = useState(true);
  const rendered = useRef(range);
  if (enabled && metrics !== measured[layout]) setMetrics(measured[layout]);

  const look = useCallback(
    (host: HTMLElement) => {
      const node = shelf.current;
      if (!node || host.clientHeight === 0) return;
      const top = host.getBoundingClientRect().top - node.getBoundingClientRect().top;
      const view = host.clientHeight;
      const near = { from: top - view * RENEW_WITHIN, to: top + view * (1 + RENEW_WITHIN) };
      if (near.from >= rendered.current.from && near.to <= rendered.current.to) return;
      rendered.current = { from: top - view * AHEAD, to: top + view * (1 + AHEAD) };
      setRange(rendered.current);
    },
    [shelf],
  );

  useLayoutEffect(() => {
    const node = shelf.current;
    if (!enabled || !node) return;
    const host = node.closest<HTMLElement>(".ra-scrollarea");
    setHosted(host !== null);
    if (!host) return;
    const settle = () => {
      if (host.clientHeight === 0) return;
      setMetrics(measure(node, layout));
      look(host);
    };
    settle();
    // Rendered before the frame that shows the new offset, or a jump down the
    // shelf would paint an empty page first.
    const onScroll = () => flushSync(() => look(host));
    host.addEventListener("scroll", onScroll, { passive: true });
    const observer = new ResizeObserver(settle);
    observer.observe(host);
    observer.observe(node);
    return () => {
      host.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [enabled, layout, look, shelf]);

  return enabled && hosted ? { metrics, ...range } : null;
}
