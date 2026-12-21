import { useEffect, useState } from "react";

/** Elements the Tab key reaches on its own. */
const TAB_STOPS = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  "summary",
  "[contenteditable]:not([contenteditable='false'])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

/**
 * Whether a scroll container must be a tab stop for the keyboard to scroll it.
 *
 * A keyboard user scrolls a region by moving focus into it. Content with tab
 * stops of its own is scrolled by tabbing through them; content without any
 * (text, a chart) is out of reach unless the container itself takes focus,
 * which WebKit, the desktop app's webview, never grants by itself. So the
 * container becomes a tab stop exactly while it overflows and holds none,
 * and adds no stop where it would only be one more press of Tab.
 */
export function useKeyboardScrollable(node: HTMLElement | null): boolean {
  const [needed, setNeeded] = useState(false);

  useEffect(() => {
    if (!node) return;
    const measure = () => {
      const overflows = node.scrollHeight > node.clientHeight || node.scrollWidth > node.clientWidth;
      setNeeded(overflows && node.querySelector(TAB_STOPS) === null);
    };
    // Observers come from the node's own window, the realm it lives in.
    // The container's own size and its children's are watched: content can
    // grow without the DOM changing (an image or a font loads). A window
    // without layout (a DOM test) has no ResizeObserver and nothing overflows.
    const view = node.ownerDocument.defaultView;
    const resize = view?.ResizeObserver ? new view.ResizeObserver(measure) : null;
    const observeChildren = () => {
      if (!resize) return;
      resize.disconnect();
      resize.observe(node);
      for (const child of node.children) resize.observe(child);
    };
    const mutation = view?.MutationObserver
      ? new view.MutationObserver(() => {
          observeChildren();
          measure();
        })
      : null;
    mutation?.observe(node, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["tabindex", "disabled", "href", "contenteditable"],
    });
    observeChildren();
    measure();
    return () => {
      mutation?.disconnect();
      resize?.disconnect();
    };
  }, [node]);

  return needed;
}
