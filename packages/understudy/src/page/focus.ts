/**
 * Focus as user input moves it: to the nearest focusable ancestor of a
 * pressed element, and through the sequential focus order on Tab and
 * Shift+Tab, which the browser performs only for trusted key presses.
 *
 * The order follows HTML's sequential focus navigation within one document:
 * positive `tabindex` values first, ascending, then everything with
 * `tabindex` 0 in composed tree order (a shadow host's tree before its light
 * children). Disabled, hidden and inert elements are skipped, as are
 * everything outside an open modal `<dialog>` and every radio button but one
 * per group. Frames are stops of their own and are not entered. Past the last
 * stop focus wraps to the first, where a browser would move into its own UI.
 */
import { composedParent, descendants, isVisible } from "./dom";

/**
 * Where navigation continues from after a press on something that cannot take
 * focus, as the browser's sequential focus navigation starting point does.
 */
const startingPoints = new WeakMap<Document, WeakRef<Element>>();

export function isFocusable(element: Element): boolean {
  const html = element as HTMLElement;
  if (typeof html.focus !== "function" || (html as HTMLButtonElement).disabled) return false;
  if (html.isContentEditable) return true;
  if (element.hasAttribute("tabindex")) return true;
  const tag = element.localName;
  if (tag === "a" || tag === "area") return element.hasAttribute("href");
  return ["button", "input", "select", "textarea", "iframe", "summary"].includes(tag);
}

/** Focus moves to the nearest focusable ancestor of a pressed element, or leaves. */
export function focusFrom(target: Element): void {
  const doc = target.ownerDocument;
  for (let node: Element | null = target; node; node = composedParent(node)) {
    if (isFocusable(node) && !isInert(node)) {
      startingPoints.delete(doc);
      (node as HTMLElement).focus({ preventScroll: true });
      return;
    }
  }
  startingPoints.set(doc, new WeakRef(target));
  const active = doc.activeElement as HTMLElement | null;
  if (active && active !== doc.body) active.blur();
}

/** Focuses an element directly, as a test step does before typing into it. */
export function focus(target: Element): void {
  startingPoints.delete(target.ownerDocument);
  (target as HTMLElement).focus({ preventScroll: true });
}

/** Moves focus to the next stop after `from` (the previous one when `backward`). */
export function navigate(from: Element, backward: boolean): void {
  const doc = from.ownerDocument;
  const stops = sequentialOrder(doc, backward);
  if (stops.length === 0) return;
  let reference: Element | null = from === doc.body || from === doc.documentElement ? null : from;
  const start = startingPoints.get(doc)?.deref();
  startingPoints.delete(doc);
  if (!reference && start?.isConnected) reference = start;
  const next = reference ? following(stops, reference, backward) : backward ? stops.at(-1) : stops[0];
  const target = next ?? (backward ? stops.at(-1) : stops[0]);
  if (!target) return;
  (target as HTMLElement).focus();
  // Tabbing into a text field selects its contents, as browsers do.
  if (target.localName === "input" && typeof (target as HTMLInputElement).select === "function") {
    const input = target as HTMLInputElement;
    if (["", "text", "search", "email", "tel", "url", "password", "number"].includes(input.type)) input.select();
  }
}

/**
 * The stop after `reference` in navigation order. A focusable reference is
 * found in the list; for anything else (a starting point, or an element that
 * left the order) the nearest stop after it in tree order counts.
 */
function following(stops: Element[], reference: Element, backward: boolean): Element | undefined {
  const index = stops.indexOf(reference);
  if (index !== -1) return stops[index + 1];
  const tree = descendants(reference.ownerDocument);
  const position = (element: Element) => tree.indexOf(element);
  const at = position(reference);
  // Only the tabindex-0 stops are in tree order; positive ones come first.
  return stops.find((stop) => (tabIndexOf(stop) > 0 ? false : backward ? position(stop) < at : position(stop) > at));
}

function sequentialOrder(doc: Document, backward: boolean): Element[] {
  const scope = topModalDialog(doc) ?? doc;
  const candidates = descendants(scope).filter(isTabbable);
  const single = selectRadioStops(candidates, backward);
  const positive = single.filter((element) => tabIndexOf(element) > 0).sort((a, b) => tabIndexOf(a) - tabIndexOf(b));
  const zero = single.filter((element) => tabIndexOf(element) === 0);
  const order = [...positive, ...zero];
  return backward ? order.reverse() : order;
}

function tabIndexOf(element: Element): number {
  return (element as HTMLElement).tabIndex;
}

function isTabbable(element: Element): boolean {
  if (!isFocusable(element) || tabIndexOf(element) < 0) return false;
  if (element.matches(":disabled")) return false;
  return isVisible(element) && !isInert(element);
}

function isInert(element: Element): boolean {
  for (let node: Element | null = element; node; node = composedParent(node)) {
    if (node.hasAttribute("inert")) return true;
  }
  return false;
}

/** The modal `<dialog>` on top, which makes the rest of the document inert. */
function topModalDialog(doc: Document): Element | null {
  const modals = descendants(doc).filter((element) => element.localName === "dialog" && element.matches(":modal"));
  return modals.at(-1) ?? null;
}

/**
 * One stop per radio group: its checked button, or with none checked the
 * first in the direction of travel.
 */
function selectRadioStops(candidates: Element[], backward: boolean): Element[] {
  const groups = new Map<string, Element[]>();
  const key = (radio: HTMLInputElement) => `${radio.form ? "form" : "doc"}:${radio.name}`;
  for (const element of candidates) {
    const radio = element as HTMLInputElement;
    if (element.localName !== "input" || radio.type !== "radio" || !radio.name) continue;
    const members = groups.get(key(radio)) ?? [];
    members.push(element);
    groups.set(key(radio), members);
  }
  return candidates.filter((element) => {
    const radio = element as HTMLInputElement;
    if (element.localName !== "input" || radio.type !== "radio" || !radio.name) return true;
    const members = (groups.get(key(radio)) ?? []).filter((member) => (member as HTMLInputElement).form === radio.form);
    const checked = members.find((member) => (member as HTMLInputElement).checked);
    if (checked) return checked === element;
    return element === (backward ? members.at(-1) : members[0]);
  });
}
