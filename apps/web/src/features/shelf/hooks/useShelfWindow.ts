import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { ShelfMetrics } from "../lib/shelf-window";
import type { ShelfLayout } from "../lib/shelf-view";

/** A shelf that is the page's, its columns set by the window, or one part of it among others, set by its own width. */
export type ShelfFit = "page" | "part";

/** How large the covers of a part are. */
export type CoverSize = "small" | "standard" | "large";

/** How much is rendered above and below the view, in view heights. */
const AHEAD = 1.5;
/**
 * How little of it may be left before it is renewed. Read through, a shelf gets
 * a row or two at a time, which a frame has time for, where a whole screen of
 * small covers is a hitch. Flung past, by more than `FLUNG` of the view between
 * two looks, it gets as much at once as it can, and renders less often.
 */
const RENEW_WITHIN = { read: 1.25, flung: 0.5 };
const FLUNG = 0.25;

const GUESS: Record<ShelfLayout, ShelfMetrics> = {
  grid: { columns: 6, pitch: 296, rowGap: 32, header: 32, sectionGap: 48 },
  list: { columns: 1, pitch: 80, rowGap: 0, header: 32, sectionGap: 32 },
};

/**
 * What the last shelf of each kind measured. The next one starts from it, so
 * a shelf that comes back has its real height at once, and the scroll offset
 * it is put back to exists. From there each shelf goes by what it measures
 * itself: several of them stand on one page, each of its own width.
 */
const measured = new Map<string, ShelfMetrics>();

/** Reads the geometry off the rendered cards; what is not on screen keeps its last value. */
function measure(shelf: HTMLElement, layout: ShelfLayout, last: ShelfMetrics): ShelfMetrics {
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
  return same ? last : next;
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
  fit: ShelfFit = "page",
  size: CoverSize = "standard",
): ShelfWindow | null {
  const [range, setRange] = useState(() => ({
    from: 0,
    // A part may lie anywhere on its page: it renders nothing until it knows where.
    to: fit === "part" || typeof window === "undefined" ? 0 : window.innerHeight * AHEAD,
  }));
  const kind = `${fit} ${layout} ${size}`;
  const expected = { kind, metrics: measured.get(kind) ?? GUESS[layout] };
  const [known, setKnown] = useState(expected);
  if (known.kind !== kind) setKnown(expected);
  const { metrics } = known.kind === kind ? known : expected;
  const latest = useRef(metrics);
  latest.current = metrics;
  const [hosted, setHosted] = useState(true);
  const rendered = useRef(range);
  const lastTop = useRef(0);

  const look = useCallback(
    (host: HTMLElement) => {
      const node = shelf.current;
      if (!node || host.clientHeight === 0) return;
      const top = host.getBoundingClientRect().top - node.getBoundingClientRect().top;
      const view = host.clientHeight;
      const within = Math.abs(top - lastTop.current) > view * FLUNG ? RENEW_WITHIN.flung : RENEW_WITHIN.read;
      lastTop.current = top;
      const near = { from: top - view * within, to: top + view * (1 + within) };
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
      const metrics = measure(node, layout, latest.current);
      if (metrics !== latest.current) {
        latest.current = metrics;
        measured.set(kind, metrics);
        setKnown({ kind, metrics });
      }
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
    // What stands over a part comes and goes, and moves it.
    if (fit === "part" && host.firstElementChild) observer.observe(host.firstElementChild);
    return () => {
      host.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [enabled, fit, kind, layout, look, shelf]);

  return enabled && hosted ? { metrics, ...range } : null;
}
