/**
 * The page side of the driver. The client bundles this module into one script
 * and installs it in the main frame when `window[RUNTIME_GLOBAL]` is missing or
 * from another build; every operation then runs here as one awaited job, so
 * an auto-waiting action costs one request however long it waits.
 */
import { RUNTIME_GLOBAL } from "../globals";
import type { Action, Assertion, BoundingBox, ErrorCode, Operation, Outcome, Read, WaitState } from "../protocol";
import { describeSelector, type Selector, type TextMatcher } from "../selector";
import { accessibleName, ariaStates, isGenericRole, nameFromContent, roleOf } from "./aria";
import {
  composedChildren,
  composedContains,
  composedText,
  deepActiveElement,
  deepElementFromPoint,
  describeElement,
  frameDocument,
  frameObstruction,
  frameOffset,
  isDisabled,
  isEditable,
  isElement,
  isHiddenByStyle,
  isInViewport,
  isVisible,
  normalizeText,
  scrollIntoViewIfNeeded,
  textRange,
} from "./dom";
import * as input from "./input";
import { refs, resolve, SelectorError } from "./query";

declare const __DRIVER_VERSION__: string;

class OperationError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

type Attempt<T> = { value: T } | { wait: string };

function failure(error: unknown): Outcome<never> {
  if (error instanceof OperationError) return { ok: false, code: error.code, message: error.message };
  if (error instanceof SelectorError) return { ok: false, code: "selector", message: error.message };
  return { ok: false, code: "action", message: error instanceof Error ? error.message : String(error) };
}

/** Wakes on the next DOM change in the main document, or after `ms`. */
function nextChange(ms: number): Promise<void> {
  return new Promise((done) => {
    const observer = new MutationObserver(() => finish());
    const timer = setTimeout(() => finish(), ms);
    function finish() {
      observer.disconnect();
      clearTimeout(timer);
      done();
    }
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  });
}

/** One rendered frame, or 50 ms where WebKit renders none. */
function nextFrame(): Promise<void> {
  return new Promise((done) => {
    const timer = setTimeout(done, 50);
    requestAnimationFrame(() => {
      clearTimeout(timer);
      done();
    });
  });
}

const BACKOFF = [0, 16, 16, 32, 50, 100];

async function until<T>(timeout: number, attempt: () => Attempt<T> | Promise<Attempt<T>>): Promise<Outcome<T>> {
  const deadline = performance.now() + timeout;
  for (let round = 0; ; round++) {
    let result: Attempt<T>;
    try {
      result = await attempt();
    } catch (error) {
      return failure(error);
    }
    if ("value" in result) return { ok: true, value: result.value };
    const remaining = deadline - performance.now();
    if (remaining <= 0) return { ok: false, code: "timeout", message: `Timed out after ${timeout} ms: ${result.wait}` };
    const pause = BACKOFF[Math.min(round, BACKOFF.length - 1)];
    if (pause === 0) await Promise.resolve();
    else await nextChange(Math.min(pause, remaining));
  }
}

/** The single element of a selector, or null; several are an error. */
function single(selector: Selector): Element | null {
  const elements = resolve(selector);
  if (elements.length > 1) {
    const listed = elements.slice(0, 5).map((element) => `  ${describeElement(element)}`);
    throw new OperationError(
      "strict",
      `${describeSelector(selector)} matched ${elements.length} elements; narrow it or pick one with nth:\n${listed.join("\n")}` +
        (elements.length > 5 ? "\n  …" : ""),
    );
  }
  return elements[0] ?? null;
}

function waitingFor(selector: Selector): string {
  return `waiting for ${describeSelector(selector)}`;
}

const MODIFIER_KEYS: Record<string, keyof input.Modifiers> = {
  Alt: "alt",
  Control: "ctrl",
  Meta: "meta",
  Shift: "shift",
};

function modifiersOf(names: string[] = []): input.Modifiers {
  const modifiers: input.Modifiers = { alt: false, ctrl: false, meta: false, shift: false };
  for (const raw of names) {
    const name = raw === "ControlOrMeta" ? (navigator.platform.startsWith("Mac") ? "Meta" : "Control") : raw;
    const key = MODIFIER_KEYS[name];
    if (!key) throw new OperationError("action", `Unknown modifier: ${raw}`);
    modifiers[key] = true;
  }
  return modifiers;
}

function rectsEqual(a: DOMRect, b: DOMRect): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/**
 * The rectangle where the user sees it: in the outermost viewport, so content
 * of a frame that a scrolling or animating container carries counts as moving
 * although it rests in the frame's own viewport.
 */
function onScreen(element: Element, rect: DOMRect): DOMRect {
  const offset = frameOffset(element);
  return new DOMRect(rect.x + offset.x, rect.y + offset.y, rect.width, rect.height);
}

/** Waits until the element can take pointer input at the chosen point, then gives the target. */
async function pointerTarget(
  element: Element,
  action: Extract<Action, { type: "click" | "hover" }>,
  force: boolean,
): Promise<Attempt<{ target: Element; x: number; y: number }>> {
  if (!force) {
    if (!isVisible(element)) return { wait: `${describeElement(element)} is not visible` };
    if (action.type === "click" && isDisabled(element)) return { wait: `${describeElement(element)} is disabled` };
  }
  const before = onScreen(element, element.getBoundingClientRect());
  await nextFrame();
  if (!element.isConnected) return { wait: "the element was removed" };
  if (!force && !rectsEqual(before, onScreen(element, element.getBoundingClientRect()))) {
    return { wait: `${describeElement(element)} is moving` };
  }
  scrollIntoViewIfNeeded(element);
  const rect = element.getBoundingClientRect();
  const x = rect.left + (action.position?.x ?? rect.width / 2);
  const y = rect.top + (action.position?.y ?? rect.height / 2);
  if (force) return { value: { target: deepElementFromPoint(element.ownerDocument, x, y) ?? element, x, y } };
  const hit = deepElementFromPoint(element.ownerDocument, x, y);
  if (!hit || !composedContains(element, hit)) {
    return {
      wait: `${hit ? describeElement(hit) : "nothing"} would receive the pointer instead of ${describeElement(element)}`,
    };
  }
  const obstruction = frameObstruction(element.ownerDocument, x, y);
  if (obstruction) return { wait: `${describeElement(element)} cannot take the pointer: ${obstruction}` };
  return { value: { target: hit, x, y } };
}

/**
 * Waits until the text can be selected by dragging over it: rendered, still,
 * and under the pointer at both ends. Gives the range and the two points.
 */
async function dragTarget(
  element: Element,
  text: string | undefined,
  force: boolean,
): Promise<Attempt<{ range: Range; from: DragPoint; to: DragPoint }>> {
  if (!force && !isVisible(element)) return { wait: `${describeElement(element)} is not visible` };
  const wanted = text === undefined ? "text" : `the text ${JSON.stringify(text)}`;
  let range = textRange(element, text);
  if (!range) return { wait: `${describeElement(element)} has no ${wanted}` };
  const before = onScreen(element, range.getBoundingClientRect());
  await nextFrame();
  if (!element.isConnected) return { wait: "the element was removed" };
  range = textRange(element, text);
  if (!range) return { wait: `${describeElement(element)} has no ${wanted}` };
  if (!force && !rectsEqual(before, onScreen(element, range.getBoundingClientRect()))) {
    return { wait: `${describeElement(element)} is moving` };
  }
  const view = element.ownerDocument.defaultView as Window;
  const first = range.getClientRects()[0];
  if (!first) return { wait: `${wanted} of ${describeElement(element)} is not rendered` };
  if (first.left < 0 || first.top < 0 || first.left >= view.innerWidth || first.bottom > view.innerHeight) {
    range.startContainer.parentElement?.scrollIntoView({
      block: "center",
      inline: "center",
      behavior: "instant" as ScrollBehavior,
    });
  }
  const rects = Array.from(range.getClientRects()).filter((rect) => rect.width > 0 && rect.height > 0);
  const head = rects[0];
  const tail = rects.at(-1);
  if (!head || !tail) return { wait: `${wanted} of ${describeElement(element)} is not rendered` };
  // Just inside the first and last characters, so each end hits the text it selects.
  const points = [
    { x: head.left + Math.min(1, head.width / 2), y: head.top + head.height / 2 },
    { x: tail.right - Math.min(1, tail.width / 2), y: tail.top + tail.height / 2 },
  ];
  const [from, to] = points.map(({ x, y }) => ({
    target: deepElementFromPoint(element.ownerDocument, x, y),
    x,
    y,
  }));
  for (const point of [from, to]) {
    if (force) continue;
    if (!point.target || !composedContains(element, point.target)) {
      const hit = point.target ? describeElement(point.target) : "nothing";
      return { wait: `${hit} would receive the pointer instead of ${describeElement(element)}` };
    }
    const obstruction = frameObstruction(element.ownerDocument, point.x, point.y);
    if (obstruction) return { wait: `${describeElement(element)} cannot take the pointer: ${obstruction}` };
  }
  const fallback = range.startContainer.parentElement ?? element;
  return {
    value: {
      range,
      from: { target: from.target ?? fallback, x: from.x, y: from.y },
      to: { target: to.target ?? fallback, x: to.x, y: to.y },
    },
  };
}

interface DragPoint {
  target: Element;
  x: number;
  y: number;
}

async function act(op: Extract<Operation, { op: "act" }>): Promise<Outcome> {
  const { action, selector } = op;
  const force = op.force ?? false;
  return until(op.timeout, async (): Promise<Attempt<unknown>> => {
    const element = single(selector);
    if (!element) return { wait: waitingFor(selector) };
    switch (action.type) {
      case "click":
      case "hover": {
        const modifiers = modifiersOf(action.type === "click" ? action.modifiers : []);
        const point = await pointerTarget(element, action, force);
        if ("wait" in point) return point;
        const { target, x, y } = point.value;
        if (action.type === "click") input.click(target, x, y, action.clickCount ?? 1, modifiers, action.button);
        else input.hover(target, x, y, modifiers);
        return { value: null };
      }
      case "selectText": {
        const drag = await dragTarget(element, action.text, force);
        if ("wait" in drag) return drag;
        input.dragSelect(drag.value.range, drag.value.from, drag.value.to, modifiersOf());
        return { value: null };
      }
      case "check": {
        const checked = ariaStates(element, roleOf(element)).checked;
        if (checked === action.checked) return { value: null };
        const point = await pointerTarget(element, { type: "click" }, force);
        if ("wait" in point) return point;
        input.click(point.value.target, point.value.x, point.value.y, 1, modifiersOf());
        if (ariaStates(element, roleOf(element)).checked !== action.checked) {
          throw new OperationError("action", `Clicking ${describeElement(element)} did not change its checked state`);
        }
        return { value: null };
      }
      case "fill":
      case "type":
      case "press": {
        if (!force && !isVisible(element)) return { wait: `${describeElement(element)} is not visible` };
        if (action.type === "fill") {
          if (!isEditable(element)) return { wait: `${describeElement(element)} is not editable` };
          input.fill(element, action.value);
          return { value: null };
        }
        input.focus(element);
        if (action.type === "type") input.type(action.text, null, navigator.platform);
        else input.press(action.key, null, navigator.platform);
        return { value: null };
      }
      case "selectOption":
        if (isDisabled(element)) return { wait: `${describeElement(element)} is disabled` };
        return { value: input.selectOptions(element, action.values) };
      case "focus":
        input.focus(element);
        return { value: null };
      case "blur":
        (element as HTMLElement).blur();
        return { value: null };
      case "scrollIntoView":
        if (!force && !isVisible(element)) return { wait: `${describeElement(element)} is not visible` };
        element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" as ScrollBehavior });
        return { value: null };
      case "dispatchEvent": {
        const view = element.ownerDocument.defaultView as Window & typeof globalThis;
        const init = { bubbles: true, cancelable: true, composed: true, ...action.init };
        return { value: element.dispatchEvent(new view.CustomEvent(action.event, init)) };
      }
    }
  });
}

function innerText(element: Element): string {
  return (element as HTMLElement).innerText ?? composedText(element);
}

function boundingBox(element: Element): BoundingBox | null {
  if (!isVisible(element)) return null;
  const rect = element.getBoundingClientRect();
  const offset = frameOffset(element);
  return { x: rect.x + offset.x, y: rect.y + offset.y, width: rect.width, height: rect.height };
}

async function read(op: Extract<Operation, { op: "read" }>): Promise<Outcome> {
  const { selector } = op;
  const now = (value: unknown): Promise<Outcome> => Promise.resolve({ ok: true, value });
  switch (op.read.type) {
    case "allInnerTexts":
      return now(resolve(selector).map(innerText));
    case "isVisible": {
      const element = single(selector);
      return now(element !== null && isVisible(element));
    }
    default:
      break;
  }
  const request: Read = op.read;
  return until(op.timeout, (): Attempt<unknown> => {
    const element = single(selector);
    if (!element) return { wait: waitingFor(selector) };
    switch (request.type) {
      case "textContent":
        return { value: composedText(element) };
      case "innerText":
        return { value: innerText(element) };
      case "inputValue":
        if (!["input", "textarea", "select"].includes(element.localName)) {
          throw new OperationError("action", `${describeElement(element)} has no input value`);
        }
        return { value: (element as HTMLInputElement).value };
      case "attribute":
        return { value: element.getAttribute(request.name) };
      case "boundingBox":
        return { value: boundingBox(element) };
      case "isEnabled":
        return { value: !isDisabled(element) };
      case "isChecked":
        return { value: ariaStates(element, roleOf(element)).checked === true };
      case "isEditable":
        return { value: isEditable(element) };
      case "describe":
        return {
          value: {
            element: describeElement(element),
            role: roleOf(element),
            name: accessibleName(element),
            visible: isVisible(element),
            box: boundingBox(element),
          },
        };
      default:
        throw new OperationError("action", `Unknown read ${(request as Read).type}`);
    }
  });
}

function textEquals(actual: string, expected: TextMatcher, contains: boolean): boolean {
  if (typeof expected !== "string") return new RegExp(expected.source, expected.flags).test(actual);
  const wanted = normalizeText(expected);
  return contains ? actual.includes(wanted) : actual === wanted;
}

function show(value: TextMatcher | null): string {
  if (value === null) return "absent";
  return typeof value === "string" ? JSON.stringify(value) : `/${value.source}/${value.flags}`;
}

/** Evaluates one assertion: whether it holds, and what was found. */
function check(selector: Selector, assertion: Assertion): { pass: boolean; found: string } {
  if (assertion.type === "count") {
    const count = resolve(selector).length;
    return { pass: count === assertion.expected, found: `${count} element(s)` };
  }
  const element = single(selector);
  const missing = { pass: false, found: "no element" };
  switch (assertion.type) {
    case "visible":
      return element ? { pass: isVisible(element), found: isVisible(element) ? "visible" : "hidden" } : missing;
    case "hidden":
      return {
        pass: !element || !isVisible(element),
        found: element ? (isVisible(element) ? "visible" : "hidden") : "no element",
      };
    case "attached":
      return { pass: element !== null, found: element ? "attached" : "no element" };
    case "enabled":
      return element ? { pass: !isDisabled(element), found: isDisabled(element) ? "disabled" : "enabled" } : missing;
    case "editable":
      return element
        ? { pass: isEditable(element), found: isEditable(element) ? "editable" : "not editable" }
        : missing;
    case "inViewport":
      return element
        ? { pass: isInViewport(element), found: isInViewport(element) ? "in the viewport" : "outside the viewport" }
        : missing;
    case "checked": {
      if (!element) return missing;
      const checked = ariaStates(element, roleOf(element)).checked;
      return { pass: checked === true, found: `checked=${String(checked ?? false)}` };
    }
    case "focused": {
      if (!element) return missing;
      const active = deepActiveElement(document);
      return { pass: active === element, found: active ? `focus on ${describeElement(active)}` : "no focus" };
    }
    case "text": {
      if (!element) return missing;
      const text = normalizeText(isVisible(element) ? innerText(element) : composedText(element));
      return { pass: textEquals(text, assertion.expected, assertion.contains), found: JSON.stringify(text) };
    }
    case "value": {
      if (!element) return missing;
      const value = (element as HTMLInputElement).value ?? "";
      return { pass: textEquals(value, assertion.expected, false), found: JSON.stringify(value) };
    }
    case "attribute": {
      if (!element) return missing;
      const value = element.getAttribute(assertion.name);
      const pass =
        assertion.expected === null ? value === null : value !== null && textEquals(value, assertion.expected, false);
      return { pass, found: value === null ? "absent" : JSON.stringify(value) };
    }
  }
}

function describeAssertion(assertion: Assertion, not: boolean): string {
  const prefix = not ? "not " : "";
  switch (assertion.type) {
    case "count":
      return `${prefix}to have ${assertion.expected} element(s)`;
    case "inViewport":
      return `${prefix}to be in the viewport`;
    case "text":
      return `${prefix}to ${assertion.contains ? "contain" : "have"} text ${show(assertion.expected)}`;
    case "value":
      return `${prefix}to have value ${show(assertion.expected)}`;
    case "attribute":
      return `${prefix}to have attribute ${assertion.name} ${show(assertion.expected)}`;
    default:
      return `${prefix}to be ${assertion.type}`;
  }
}

async function expectation(op: Extract<Operation, { op: "expect" }>): Promise<Outcome> {
  let found = "";
  const outcome = await until(op.timeout, (): Attempt<null> => {
    const result = check(op.selector, op.assertion);
    found = result.found;
    return result.pass !== op.not ? { value: null } : { wait: "" };
  });
  if (outcome.ok || outcome.code !== "timeout") return outcome;
  return {
    ok: false,
    code: "assertion",
    message: `Expected ${describeSelector(op.selector)} ${describeAssertion(op.assertion, op.not)} within ${op.timeout} ms; found ${found}`,
  };
}

function wait(op: Extract<Operation, { op: "wait" }>): Promise<Outcome> {
  const states: Record<WaitState, (element: Element | null) => boolean> = {
    attached: (element) => element !== null,
    detached: (element) => element === null,
    visible: (element) => element !== null && isVisible(element),
    hidden: (element) => element === null || !isVisible(element),
  };
  return until(
    op.timeout,
    (): Attempt<null> =>
      states[op.state](single(op.selector))
        ? { value: null }
        : { wait: `waiting for ${describeSelector(op.selector)} to be ${op.state}` },
  );
}

// ——— Snapshot ———

const SKIPPED = new Set(["script", "style", "noscript", "template", "head", "meta", "link", "title"]);

class Truncated extends Error {}

function hiddenHere(element: Element): boolean {
  if (element.getAttribute("aria-hidden") === "true" || element.hasAttribute("inert")) return true;
  return isHiddenByStyle(element);
}

function hasRoledDescendant(element: Element): boolean {
  for (const child of composedChildren(element)) {
    if (!isElement(child) || hiddenHere(child)) continue;
    if (child.localName === "iframe" || !isGenericRole(roleOf(child)) || hasRoledDescendant(child)) return true;
  }
  return false;
}

function isInline(element: Element): boolean {
  const display = element.ownerDocument.defaultView?.getComputedStyle(element).display ?? "inline";
  return display.startsWith("inline") || display === "contents";
}

function clip(text: string, limit = 160): string {
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
}

function snapshotOf(root: Element, maxLines: number): string {
  refs.clear();
  let counter = 0;
  const lines: string[] = [];
  const emit = (depth: number, line: string) => {
    if (lines.length >= maxLines) throw new Truncated();
    lines.push(`${"  ".repeat(depth)}${line}`);
  };
  const ref = (element: Element) => {
    const id = `e${++counter}`;
    refs.set(id, new WeakRef(element));
    return id;
  };
  const visitChildren = (parent: Node, depth: number) => {
    let text = "";
    const flush = () => {
      const normalized = normalizeText(text);
      if (normalized) emit(depth, `- text: ${JSON.stringify(clip(normalized))}`);
      text = "";
    };
    for (const child of composedChildren(parent)) {
      if (child.nodeType === Node.TEXT_NODE) {
        text += (child as Text).data;
        continue;
      }
      if (!isElement(child) || SKIPPED.has(child.localName) || hiddenHere(child)) continue;
      if (child.localName === "iframe" || child.localName === "frame") {
        flush();
        const doc = frameDocument(child);
        emit(depth, `- iframe [ref=${ref(child)}]${doc?.body ? ":" : ""}`);
        if (doc?.body) visitChildren(doc.body, depth + 1);
        continue;
      }
      const role = roleOf(child);
      if (isGenericRole(role)) {
        if (isInline(child) && !hasRoledDescendant(child)) {
          text += composedText(child);
        } else {
          flush();
          visitChildren(child, depth);
        }
        continue;
      }
      flush();
      const name = accessibleName(child);
      const states = ariaStates(child, role);
      const flags = Object.entries(states)
        .filter(([, value]) => value !== false && value !== undefined)
        .map(([key, value]) => (value === true ? `[${key}]` : `[${key}=${String(value)}]`))
        .join(" ");
      let line = `- ${role}${name ? ` ${JSON.stringify(clip(name))}` : ""}${flags ? ` ${flags}` : ""} [ref=${ref(child)}]`;
      if (["input", "textarea"].includes(child.localName) && (child as HTMLInputElement).value) {
        line += `: ${JSON.stringify(clip((child as HTMLInputElement).value))}`;
      }
      const leaf = nameFromContent(role as string) && !hasRoledDescendant(child);
      if (leaf || child.localName === "input" || child.localName === "textarea") {
        emit(depth, line);
        continue;
      }
      const at = lines.length;
      emit(depth, line);
      visitChildren(child, depth + 1);
      if (lines.length > at + 1) lines[at] += ":";
    }
    flush();
  };
  try {
    visitChildren(root, 0);
  } catch (error) {
    if (!(error instanceof Truncated)) throw error;
    lines.push(`… (truncated at ${maxLines} lines; snapshot a narrower selector)`);
  }
  return lines.join("\n");
}

async function snapshot(op: Extract<Operation, { op: "snapshot" }>): Promise<Outcome> {
  const selector = op.selector;
  return until(op.timeout, (): Attempt<string> => {
    const root = selector ? single(selector) : document.body;
    if (!root) return { wait: selector ? waitingFor(selector) : "waiting for the document body" };
    return { value: snapshotOf(root, op.maxLines ?? 2000) };
  });
}

type ElementFunction = (element: Element, arg: unknown) => unknown;

function evaluate(op: Extract<Operation, { op: "evaluate" }>, fn: ElementFunction | undefined): Promise<Outcome> {
  if (typeof fn !== "function") return Promise.resolve(failure(new OperationError("action", "No function to call")));
  return until(op.timeout, async (): Promise<Attempt<unknown>> => {
    const element = single(op.selector);
    if (!element) return { wait: waitingFor(op.selector) };
    return { value: await fn(element, op.arg) };
  });
}

async function run(operation: Operation, fn?: ElementFunction): Promise<Outcome> {
  try {
    switch (operation.op) {
      case "count":
        return { ok: true, value: resolve(operation.selector).length };
      case "wait":
        return await wait(operation);
      case "act":
        return await act(operation);
      case "read":
        return await read(operation);
      case "expect":
        return await expectation(operation);
      case "keyboard":
        if (operation.action.type === "press") input.press(operation.action.key, null, navigator.platform);
        else input.type(operation.action.text, null, navigator.platform);
        return { ok: true, value: null };
      case "snapshot":
        return await snapshot(operation);
      case "evaluate":
        return await evaluate(operation, fn);
    }
  } catch (error) {
    return failure(error);
  }
}

Object.defineProperty(window, RUNTIME_GLOBAL, {
  value: Object.freeze({ version: __DRIVER_VERSION__, run }),
  configurable: true,
});
