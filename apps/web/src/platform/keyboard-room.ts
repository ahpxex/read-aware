import { isEditableKeyTarget } from "./app-keydown";
import { isMobileOS } from "./environment";

/** What scrolls the field within the page, innermost first. */
function scrollersOf(field: Element): Element[] {
  const scrollers: Element[] = [];
  for (let at = field.parentElement; at; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY)) scrollers.push(at);
  }
  return scrollers;
}

/**
 * Brings the field being typed into back into view when a phone's keyboard
 * takes the bottom of the page. The shells shorten the page to what the
 * keyboard leaves (MainActivity's insets listener, KeyboardBridge.m), so
 * whatever is laid out from the bottom edge moves up on its own; a field in the
 * middle of a page that scrolls stays where it was, now below the page's end.
 *
 * WebKit gives a `fixed` page its new height a frame or more after the window
 * has it, and until then there is nowhere to scroll to. So this goes by the size
 * of what scrolls, for as long as the field is being typed into: a keyboard that
 * grows by a row of candidates is answered the same way.
 */
export function keepFocusedFieldInView(): void {
  if (!isMobileOS()) return;
  let height = window.innerHeight;
  let release = () => {};
  window.addEventListener("resize", () => {
    const shorter = window.innerHeight < height;
    height = window.innerHeight;
    release();
    const field = document.activeElement;
    if (!shorter || !field || !isEditableKeyTarget(field)) return;
    const observer = new ResizeObserver(() => {
      const { top, bottom } = field.getBoundingClientRect();
      if (top < 0 || bottom > window.innerHeight) field.scrollIntoView({ block: "center" });
    });
    for (const scroller of scrollersOf(field)) observer.observe(scroller);
    release = () => {
      observer.disconnect();
      field.removeEventListener("blur", release);
    };
    field.addEventListener("blur", release);
  });
}
