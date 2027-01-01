import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "@/i18n";
import { createLogger } from "@/platform/logger";
import type { PluginResultRunner } from "../components/plugin-view-types";
import type { PluginDrawing } from "../lib/plugin-types";
import {
  isReadersKey,
  pluginDrawingOwner,
  readDrawingMessage,
  DRAWING_HEIGHT,
  drawingFonts,
  drawingLook,
  type DrawingMessage,
} from "../lib/plugin-drawing";

const log = createLogger("plugins");

/** A drawing that has not said it is there by now will not: a file that is missing, or one without `drawing.js`. */
export const READY_TIMEOUT_MS = 10_000;
/** A page that fills its place is no lower than this, however little room is left. */
const FILL_MIN = 240;

const within = (height: number) => Math.min(DRAWING_HEIGHT.max, Math.max(DRAWING_HEIGHT.min, Math.ceil(height)));

const px = (value: string) => Number.parseFloat(value) || 0;

/** The nearest thing around `element` that scrolls, or nothing. */
function scrollerOf(element: Element): Element | null {
  for (let at = element.parentElement; at; at = at.parentElement)
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  return null;
}

/** How far down the document an element is laid out, whatever moves it for the moment, as a page coming in does. */
function topOf(element: Element): number {
  let top = 0;
  for (let at: Element | null = element; at instanceof HTMLElement; at = at.offsetParent) top += at.offsetTop;
  return top;
}

/**
 * A plugin's page in its frame: hands it the data and the app's look, as they
 * are and as they change, and takes what it says: its height, the keys pressed
 * in it, and messages for its plugin.
 */
export function usePluginDrawing(view: PluginDrawing, onResult: PluginResultRunner, patience = READY_TIMEOUT_MS) {
  const { i18n } = useTranslation();
  const owner = pluginDrawingOwner(view);
  const [attempt, setAttempt] = useState(0);
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [content, setContent] = useState<number | null>(null);
  const [filled, setFilled] = useState<number | null>(null);
  const src = owner?.url(view.page);
  const { height = "content", data } = view;

  // The page opens once; the newest view's own callbacks answer it.
  const current = useRef({ view, onResult, locale: i18n.language });
  useLayoutEffect(() => {
    current.current = { view, onResult, locale: i18n.language };
  });

  const tell = useCallback((state: Record<string, unknown>) => {
    // The frame's origin is its own and has no name to send to; where it may go is the app's `frame-src`.
    frame.current?.contentWindow?.postMessage({ readaware: 1, type: "state", ...state }, "*");
  }, []);
  const tellLook = useCallback(
    (fonts?: string) => {
      const element = frame.current;
      if (element) tell({ look: { ...drawingLook(element, current.current.locale), ...(fonts ? { fonts } : {}) } });
    },
    [tell],
  );

  const hear = useCallback(
    (message: DrawingMessage) => {
      const element = frame.current;
      if (!element) return;
      if (message.type === "ready") {
        const { view: latest, locale } = current.current;
        tell({ look: drawingLook(element, locale), data: latest.data ?? null });
        void drawingFonts(element.ownerDocument).then((fonts) => fonts && tellLook(fonts));
        setReady(true);
      } else if (message.type === "size") setContent(within(message.height));
      else if (message.type === "key") {
        if (isReadersKey(element, message.key))
          element.dispatchEvent(new KeyboardEvent("keydown", { ...message.key, bubbles: true, cancelable: true }));
      } else if (message.type === "link")
        void owner?.openLink?.(message.url).catch((error: unknown) => log.warn("A page's link did not open", error));
      else {
        const { view: latest, onResult: run } = current.current;
        // In the background: what is pressed in the page must not cover the page.
        if (latest.onMessage) void run(() => latest.onMessage!(message.message), { background: true });
      }
    },
    [owner, tell, tellLook],
  );

  useEffect(() => {
    if (!src) return;
    setReady(false);
    setContent(null);
    setFailed(false);
    let there = false;
    const timer = setTimeout(() => {
      if (there) return;
      log.warn(`A plugin's page did not open, or does not load /__readaware/drawing.js: ${src}`);
      setFailed(true);
    }, patience);
    const listen = (event: MessageEvent) => {
      if (!frame.current || event.source !== frame.current.contentWindow) return;
      const message = readDrawingMessage(event.data);
      if (!message) return;
      if (message.type === "ready") there = true;
      hear(message);
    };
    window.addEventListener("message", listen);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("message", listen);
    };
  }, [src, attempt, hear, patience]);

  useEffect(() => {
    if (ready) tell({ data: data ?? null });
  }, [ready, data, tell]);

  // A frame as tall as its page has nothing to scroll: no gutter of a scroll bar beside it.
  const fits = height === "content" && content !== null && content < DRAWING_HEIGHT.max;
  useEffect(() => {
    if (ready) tell({ fits });
  }, [ready, fits, tell]);

  // The app's theme, type and language, as they change under an open page.
  useEffect(() => {
    if (!ready) return;
    tellLook();
    const observer = new MutationObserver(() => tellLook());
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme", "data-motion", "data-eink", "style", "class"],
    });
    return () => observer.disconnect();
  }, [ready, tellLook, i18n.language]);

  useLayoutEffect(() => {
    const element = frame.current;
    const scroller = height === "fill" && element ? scrollerOf(element) : null;
    if (!element || !scroller) return;
    const measure = () => {
      const above = topOf(element) - topOf(scroller);
      // What is kept free under it, by all that is around it.
      let below = px(getComputedStyle(scroller).paddingBottom);
      for (let around = element.parentElement; around && around !== scroller; around = around.parentElement)
        below += px(getComputedStyle(around).paddingBottom);
      setFilled(Math.max(FILL_MIN, Math.floor(scroller.clientHeight - above - below)));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [height, failed]);

  return {
    frame,
    /** Another frame for each try: an element whose page failed is not asked again. */
    key: `${src}#${attempt}`,
    src,
    ready,
    // A view from no running plugin has no page to open.
    failed: failed || !src,
    height: typeof height === "number" ? height : height === "fill" ? (filled ?? FILL_MIN) : content,
    retry: () => setAttempt((value) => value + 1),
  };
}
