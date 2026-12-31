import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/**
 * The keyboard stays in the modal surface on top (Dialog, Sidebar, Settings,
 * a palette), and goes back where it was once that surface closes.
 *
 * `aria-modal` tells a screen reader that the page behind is out of reach; it
 * does not keep Tab from walking into it. Every modal surface shares one stack
 * here, so only the one opened last holds the keyboard, and the one under it
 * has it back when that one goes, whatever order they close in.
 *
 * What a surface opens floats outside its element: a Select's list, a menu and
 * a palette are portaled to the body and marked `data-ui-portal`, and notices
 * (`data-ui-notices`) lie over everything. Focus may go there. Tab goes round
 * the surface and the notices, so that a notice's action can be pressed.
 */

const FOCUSABLE = [
  "a[href]",
  "area[href]",
  "button",
  "input",
  "select",
  "textarea",
  "summary",
  "iframe",
  "audio[controls]",
  "video[controls]",
  "[contenteditable]:not([contenteditable=false])",
  "[tabindex]",
].join(",");

/** Marks the region of notices, which Tab reaches from any modal surface. */
export const NOTICES_ATTRIBUTE = "data-ui-notices";

function isShown(element: HTMLElement): boolean {
  if (element.closest("[inert],[hidden]")) return false;
  const view = element.ownerDocument.defaultView;
  for (let at: HTMLElement | null = element; at; at = at.parentElement) {
    const style = view?.getComputedStyle(at);
    if (style?.display === "none") return false;
    // Inherited, and a descendant may be visible again: the element's own value tells.
    if (at === element && style?.visibility === "hidden") return false;
  }
  return true;
}

/** One stop per radio group: the chosen one, or its first. */
function isRadioStop(element: HTMLElement, all: readonly HTMLElement[]): boolean {
  if (!(element instanceof HTMLInputElement) || element.type !== "radio" || !element.name) return true;
  const group = all.filter(
    (other): other is HTMLInputElement =>
      other instanceof HTMLInputElement &&
      other.type === "radio" &&
      other.name === element.name &&
      other.form === element.form,
  );
  return element === (group.find((radio) => radio.checked) ?? group[0]);
}

/** What Tab stops at inside `root`, in order. */
export function tabStops(root: ParentNode): HTMLElement[] {
  const reachable = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (element) => element.tabIndex >= 0 && !element.matches(":disabled") && isShown(element),
  );
  return reachable.filter((element) => isRadioStop(element, reachable));
}

type Surface = {
  element: () => HTMLElement | null;
  /** What had the focus when it opened. */
  opener: HTMLElement | null;
  /** Everything the keyboard could be on then, in order: what is nearest to an opener that is gone. */
  around: readonly HTMLElement[];
};
const surfaces: Surface[] = [];
const surfaceOnTop = (): Surface | undefined => surfaces[surfaces.length - 1];
/** The way a Tab the browser carries out is going, until it has gone. */
let tabbing: "forward" | "backward" | null = null;

/** Whether focus on `node` is on a notice, which every modal surface lets through. */
export const inNotices = (node: Element): boolean => node.closest(`[${NOTICES_ATTRIBUTE}]`) !== null;

const inFloating = (node: Element) => node.closest(`[data-ui-portal],[${NOTICES_ATTRIBUTE}]`) !== null;

function handleTab(event: KeyboardEvent) {
  if (event.key !== "Tab" || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
  const root = surfaceOnTop()?.element();
  if (!root) return;
  const notices = root.ownerDocument.querySelector(`[${NOTICES_ATTRIBUTE}]`);
  const focused = root.ownerDocument.activeElement;
  // A list or menu opened from the surface has the keyboard: its own keys apply.
  if (focused && !root.contains(focused) && !notices?.contains(focused) && inFloating(focused)) return;
  const inside = tabStops(root);
  const stops = notices && !root.contains(notices) ? [...inside, ...tabStops(notices)] : inside;
  const goTo = (stop: HTMLElement | undefined) => {
    event.preventDefault();
    if (stop) stop.focus();
    else root.focus({ preventScroll: true });
  };
  const step = event.shiftKey ? -1 : 1;
  const at = takesFocus(focused) ? stops.indexOf(focused) : -1;
  const next = at + step;
  if (at !== -1 && (at >= inside.length || next < 0 || next >= inside.length)) {
    goTo(stops[(next + stops.length) % stops.length]);
    return;
  }
  if (at === -1) {
    // From the surface itself, or something in it Tab does not stop at.
    const way = event.shiftKey ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
    const more =
      focused && root.contains(focused) && inside.some((stop) => focused.compareDocumentPosition(stop) & way);
    if (!more) {
      goTo(stops[event.shiftKey ? stops.length - 1 : 0]);
      return;
    }
  }
  // Between two stops of the surface the browser moves the focus: it knows
  // which kinds of control the reader's system lets Tab stop at.
  tabbing = event.shiftKey ? "backward" : "forward";
}

/** A Tab the browser carried out went past every control it stops at: it goes round instead of out. */
function handleFocusIn(event: FocusEvent) {
  const way = tabbing;
  tabbing = null;
  const root = surfaceOnTop()?.element();
  if (!way || !root || !(event.target instanceof Element)) return;
  if (root.contains(event.target) || inFloating(event.target)) return;
  const stops = tabStops(root);
  (stops[way === "forward" ? 0 : stops.length - 1] ?? root).focus();
}

function handleTabEnd() {
  tabbing = null;
}

function listen(): void {
  document.addEventListener("keydown", handleTab);
  document.addEventListener("keyup", handleTabEnd);
  document.addEventListener("focusin", handleFocusIn);
}

function unlisten(): void {
  document.removeEventListener("keydown", handleTab);
  document.removeEventListener("keyup", handleTabEnd);
  document.removeEventListener("focusin", handleFocusIn);
  tabbing = null;
}

/** Where a closed surface's focus goes: its opener, or what is nearest to where that was. */
function returnsTo({ opener, around }: Surface): HTMLElement | null {
  if (!opener) return null;
  const stands = (element: HTMLElement) => element.isConnected && element.tabIndex >= 0 && isShown(element);
  if (opener.isConnected && isShown(opener)) return opener;
  const at = around.indexOf(opener);
  if (at === -1) return null;
  return around.slice(at + 1).find(stands) ?? around.slice(0, at).reverse().find(stands) ?? null;
}

function giveBack(surface: Surface, root: HTMLElement | null): void {
  // One opened from this one gives the focus back past it.
  for (const other of surfaces) {
    if (!other.opener || !root?.contains(other.opener)) continue;
    other.opener = surface.opener;
    other.around = surface.around;
  }
  const focused = document.activeElement;
  // Whatever closed it may have put the focus somewhere on purpose.
  if (focused && focused !== document.body && !root?.contains(focused)) return;
  const top = surfaceOnTop()?.element();
  const back = returnsTo(surface);
  const target = back && (!top || top.contains(back)) ? back : top;
  target?.focus({ preventScroll: true });
}

/** Whether `element` takes the focus as an HTML element does (an SVG one can, too). */
const takesFocus = (element: Element | null): element is HTMLElement => element !== null && "focus" in element;

/** What has the focus, for a surface about to open; null when nothing in particular does. */
function focusedNow(): Pick<Surface, "opener" | "around"> {
  const active = document.activeElement;
  if (!takesFocus(active) || active === document.body) return { opener: null, around: [] };
  return { opener: active, around: [...document.querySelectorAll<HTMLElement>(FOCUSABLE)] };
}

/**
 * While `open`, Tab stays in the surface `ref` holds; closing it gives the
 * focus back to what had it, or to what is nearest once that is gone. Taking
 * the focus on opening is the surface's own business: when it is drawn, and
 * on what, differs.
 */
export function useModalFocus(open: boolean, ref: RefObject<HTMLElement | null>): void {
  // Read while rendering: a field in the surface with `autoFocus` has the
  // focus by the time any effect runs.
  const before = useRef<ReturnType<typeof focusedNow> | null>(null);
  if (!open) before.current = null;
  else before.current ??= focusedNow();

  const held = useRef<Surface | null>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const surface: Surface = { element: () => ref.current, ...(before.current ?? focusedNow()) };
    held.current = surface;
    if (surfaces.length === 0) listen();
    surfaces.push(surface);
    // A surface drawn later has no element yet, and one that goes with this
    // commit has none any more.
    const drawn = ref.current;
    return () => {
      // oxlint-disable-next-line react-hooks/exhaustive-deps -- the element as of closing is the one that had the focus
      const root = ref.current ?? drawn;
      held.current = null;
      surfaces.splice(surfaces.indexOf(surface), 1);
      if (surfaces.length === 0) unlisten();
      // Once everything that closes or opens with it has: another surface may
      // take its place, and StrictMode opens the same one again.
      queueMicrotask(() => {
        if (!held.current) giveBack(surface, root);
      });
    };
  }, [open, ref]);

  // A step of the surface that gives way to the next takes the focused control
  // with it, and the browser leaves the focus on the page behind.
  const within = useRef(false);
  useEffect(() => {
    const root = open ? ref.current : null;
    const active = root?.ownerDocument.activeElement;
    if (!root || !active || surfaceOnTop() !== held.current) within.current = false;
    else if (active !== root.ownerDocument.body) within.current = root.contains(active);
    else if (within.current) root.focus({ preventScroll: true });
  });
}
