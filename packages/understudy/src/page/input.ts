/**
 * Input as page events. They reach every listener like user input, but they
 * are not trusted events and have no native side effects: no CSS :hover, no
 * text selection by dragging, no menu-bar shortcuts. Focus moves as input moves
 * it (./focus.ts), Tab and Shift+Tab included.
 * Text is inserted with the editing commands, so inputs, textareas and
 * contenteditable regions update and fire `beforeinput`/`input` as typing does.
 */
import type { MouseButton } from "../protocol";
import { composedParent, deepActiveElement, isElement } from "./dom";
import { focus, focusFrom, navigate } from "./focus";

export { focus };

export interface Modifiers {
  alt: boolean;
  ctrl: boolean;
  meta: boolean;
  shift: boolean;
}

const NO_MODIFIERS: Modifiers = { alt: false, ctrl: false, meta: false, shift: false };

/** `MouseEvent.button` of each button, and its bit in `MouseEvent.buttons`. */
const BUTTONS: Record<MouseButton, { button: number; bit: number }> = {
  left: { button: 0, bit: 1 },
  middle: { button: 1, bit: 4 },
  right: { button: 2, bit: 2 },
};

function pointerInit(
  target: Element,
  x: number,
  y: number,
  modifiers: Modifiers,
  buttons: number,
  detail: number,
  button = 0,
) {
  const view = target.ownerDocument.defaultView as Window;
  return {
    bubbles: true,
    cancelable: true,
    composed: true,
    view,
    detail,
    clientX: x,
    clientY: y,
    screenX: x + view.screenX,
    screenY: y + view.screenY,
    button,
    buttons,
    altKey: modifiers.alt,
    ctrlKey: modifiers.ctrl,
    metaKey: modifiers.meta,
    shiftKey: modifiers.shift,
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
    width: 1,
    height: 1,
    pressure: buttons ? 0.5 : 0,
  };
}

function constructors(target: Element) {
  const view = target.ownerDocument.defaultView as Window & typeof globalThis;
  return { PointerEvent: view.PointerEvent, MouseEvent: view.MouseEvent, KeyboardEvent: view.KeyboardEvent };
}

/** The element under the pointer, per target document; enter/leave follow it. */
const hovered = new WeakMap<Document, Element>();

export function hover(target: Element, x: number, y: number, modifiers: Modifiers = NO_MODIFIERS): void {
  const { PointerEvent, MouseEvent } = constructors(target);
  const doc = target.ownerDocument;
  const previous = hovered.get(doc);
  const init = pointerInit(target, x, y, modifiers, 0, 0);
  if (previous !== target) {
    if (previous?.isConnected) {
      previous.dispatchEvent(new PointerEvent("pointerout", { ...init, relatedTarget: target }));
      previous.dispatchEvent(new MouseEvent("mouseout", { ...init, relatedTarget: target }));
      for (const element of exited(previous, target)) {
        element.dispatchEvent(new PointerEvent("pointerleave", { ...init, bubbles: false, relatedTarget: target }));
        element.dispatchEvent(new MouseEvent("mouseleave", { ...init, bubbles: false, relatedTarget: target }));
      }
    }
    target.dispatchEvent(new PointerEvent("pointerover", { ...init, relatedTarget: previous ?? null }));
    target.dispatchEvent(new MouseEvent("mouseover", { ...init, relatedTarget: previous ?? null }));
    for (const element of exited(target, previous ?? null).reverse()) {
      element.dispatchEvent(
        new PointerEvent("pointerenter", { ...init, bubbles: false, relatedTarget: previous ?? null }),
      );
      element.dispatchEvent(new MouseEvent("mouseenter", { ...init, bubbles: false, relatedTarget: previous ?? null }));
    }
    hovered.set(doc, target);
  }
  target.dispatchEvent(new PointerEvent("pointermove", init));
  target.dispatchEvent(new MouseEvent("mousemove", init));
}

/** Ancestors of `from` (inclusive) that are not ancestors of `to`. */
function exited(from: Element, to: Element | null): Element[] {
  const keep = new Set<Element>();
  for (let node: Element | null = to; node; node = composedParent(node)) keep.add(node);
  const result: Element[] = [];
  for (let node: Element | null = from; node && !keep.has(node); node = composedParent(node)) result.push(node);
  return result;
}

/**
 * A click with `button`: pointer and mouse down and up, focus on the press,
 * then `click` for the left button, `auxclick` for the others and
 * `contextmenu` after the right one (its order on Windows and Linux; macOS
 * sends it on the press).
 */
export function click(
  target: Element,
  x: number,
  y: number,
  clickCount: number,
  modifiers: Modifiers = NO_MODIFIERS,
  button: MouseButton = "left",
): void {
  const { PointerEvent, MouseEvent } = constructors(target);
  const pressed = BUTTONS[button];
  hover(target, x, y, modifiers);
  for (let detail = 1; detail <= clickCount; detail++) {
    const down = pointerInit(target, x, y, modifiers, pressed.bit, detail, pressed.button);
    const up = pointerInit(target, x, y, modifiers, 0, detail, pressed.button);
    const pointerAllowed = target.dispatchEvent(new PointerEvent("pointerdown", down));
    // A cancelled pointerdown suppresses the compatibility mouse events.
    const mouseAllowed = pointerAllowed && target.dispatchEvent(new MouseEvent("mousedown", down));
    if (mouseAllowed) focusFrom(target);
    target.dispatchEvent(new PointerEvent("pointerup", up));
    if (pointerAllowed) target.dispatchEvent(new MouseEvent("mouseup", up));
    target.dispatchEvent(new PointerEvent(button === "left" ? "click" : "auxclick", up));
    if (button === "right") target.dispatchEvent(new PointerEvent("contextmenu", up));
  }
  if (clickCount === 2 && button === "left") {
    target.dispatchEvent(new MouseEvent("dblclick", pointerInit(target, x, y, modifiers, 0, 2)));
  }
}

/**
 * Selects `range` as a mouse drag across it does: the press at `from`, the
 * selection that dragging makes, a move to `to` and the release there, then a
 * click on the nearest element both ends share, as UI Events specifies for a
 * press and release on different targets.
 */
export function dragSelect(
  range: Range,
  from: { target: Element; x: number; y: number },
  to: { target: Element; x: number; y: number },
  modifiers: Modifiers = NO_MODIFIERS,
): void {
  const { PointerEvent, MouseEvent } = constructors(from.target);
  hover(from.target, from.x, from.y, modifiers);
  const down = pointerInit(from.target, from.x, from.y, modifiers, 1, 1);
  const pointerAllowed = from.target.dispatchEvent(new PointerEvent("pointerdown", down));
  const mouseAllowed = pointerAllowed && from.target.dispatchEvent(new MouseEvent("mousedown", down));
  if (mouseAllowed) {
    focusFrom(from.target);
    const selection = from.target.ownerDocument.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  const moving = pointerInit(to.target, to.x, to.y, modifiers, 1, 0);
  to.target.dispatchEvent(new PointerEvent("pointermove", moving));
  if (pointerAllowed) to.target.dispatchEvent(new MouseEvent("mousemove", moving));
  hovered.set(to.target.ownerDocument, to.target);
  const up = pointerInit(to.target, to.x, to.y, modifiers, 0, 1);
  to.target.dispatchEvent(new PointerEvent("pointerup", up));
  if (pointerAllowed) to.target.dispatchEvent(new MouseEvent("mouseup", up));
  const shared = commonAncestor(from.target, to.target);
  if (shared) shared.dispatchEvent(new PointerEvent("click", up));
}

/** The nearest element that contains both, in the composed tree. */
function commonAncestor(a: Element, b: Element): Element | null {
  const ancestors = new Set<Element>();
  for (let node: Element | null = a; node; node = composedParent(node)) ancestors.add(node);
  for (let node: Element | null = b; node; node = composedParent(node)) if (ancestors.has(node)) return node;
  return null;
}

/** Replaces the value of an input, textarea or contenteditable region. */
export function fill(target: Element, value: string): void {
  focus(target);
  const doc = target.ownerDocument;
  const tag = target.localName;
  if (tag === "input" || tag === "textarea") {
    const control = target as HTMLInputElement;
    const textual =
      tag === "textarea" || ["", "text", "search", "email", "tel", "url", "password"].includes(control.type);
    if (!textual) {
      setNativeValue(control, value);
      return;
    }
    control.select();
  } else {
    const selection = doc.getSelection();
    const range = doc.createRange();
    range.selectNodeContents(target);
    selection?.removeAllRanges();
    selection?.addRange(range);
  }
  const inserted = value === "" ? doc.execCommand("delete") : doc.execCommand("insertText", false, value);
  const current =
    tag === "input" || tag === "textarea" ? (target as HTMLInputElement).value : (target as HTMLElement).innerText;
  if (!inserted || current.replace(/\n$/, "") !== value) {
    if (tag === "input" || tag === "textarea") setNativeValue(target as HTMLInputElement, value);
    else throw new Error("The editable region did not accept the text");
  }
}

/** For controls without editing commands: set through the prototype setter so frameworks notice. */
function setNativeValue(control: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const view = control.ownerDocument.defaultView as Window & typeof globalThis;
  const prototype =
    control.localName === "textarea" ? view.HTMLTextAreaElement.prototype : view.HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(control, value);
  control.dispatchEvent(new view.Event("input", { bubbles: true, composed: true }));
  control.dispatchEvent(new view.Event("change", { bubbles: true }));
}

export function selectOptions(target: Element, values: string[]): string[] {
  if (target.localName !== "select") throw new Error("Not a <select> element");
  const select = target as HTMLSelectElement;
  const options = Array.from(select.options);
  const chosen = values.map((value) => {
    const option = options.find(
      (candidate) => candidate.value === value || candidate.label === value || candidate.text === value,
    );
    if (!option) throw new Error(`No option ${JSON.stringify(value)}`);
    return option;
  });
  if (!select.multiple && chosen.length > 1) throw new Error("The <select> takes one value");
  for (const option of options) option.selected = chosen.includes(option);
  const view = select.ownerDocument.defaultView as Window & typeof globalThis;
  select.dispatchEvent(new view.Event("input", { bubbles: true, composed: true }));
  select.dispatchEvent(new view.Event("change", { bubbles: true }));
  return chosen.map((option) => option.value);
}

interface KeyDefinition {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
}

const NAMED_KEYS: Record<string, [code: string, keyCode: number, text?: string]> = {
  Backspace: ["Backspace", 8],
  Tab: ["Tab", 9],
  Enter: ["Enter", 13, "\r"],
  Escape: ["Escape", 27],
  " ": ["Space", 32, " "],
  Space: ["Space", 32, " "],
  PageUp: ["PageUp", 33],
  PageDown: ["PageDown", 34],
  End: ["End", 35],
  Home: ["Home", 36],
  ArrowLeft: ["ArrowLeft", 37],
  ArrowUp: ["ArrowUp", 38],
  ArrowRight: ["ArrowRight", 39],
  ArrowDown: ["ArrowDown", 40],
  Delete: ["Delete", 46],
  Shift: ["ShiftLeft", 16],
  Control: ["ControlLeft", 17],
  Alt: ["AltLeft", 18],
  Meta: ["MetaLeft", 91],
};
for (let n = 1; n <= 12; n++) NAMED_KEYS[`F${n}`] = [`F${n}`, 111 + n];

const PUNCTUATION: Record<string, [string, number]> = {
  ",": ["Comma", 188],
  ".": ["Period", 190],
  "/": ["Slash", 191],
  ";": ["Semicolon", 186],
  "'": ["Quote", 222],
  "[": ["BracketLeft", 219],
  "]": ["BracketRight", 221],
  "\\": ["Backslash", 220],
  "-": ["Minus", 189],
  "=": ["Equal", 187],
  "`": ["Backquote", 192],
};

function keyDefinition(key: string): KeyDefinition {
  const named = NAMED_KEYS[key];
  if (named) return { key: key === "Space" ? " " : key, code: named[0], keyCode: named[1], text: named[2] };
  if (graphemes(key).length !== 1) throw new Error(`Unknown key: ${key}`);
  if (/^[a-z]$/i.test(key))
    return { key, code: `Key${key.toUpperCase()}`, keyCode: key.toUpperCase().charCodeAt(0), text: key };
  if (/^[0-9]$/.test(key)) return { key, code: `Digit${key}`, keyCode: key.charCodeAt(0), text: key };
  const punctuation = PUNCTUATION[key];
  if (punctuation) return { key, code: punctuation[0], keyCode: punctuation[1], text: key };
  return { key, code: "", keyCode: 0, text: key };
}

const MODIFIER_NAMES: Record<string, keyof Modifiers> = { Alt: "alt", Control: "ctrl", Meta: "meta", Shift: "shift" };

/**
 * Presses a key or a chord such as `Meta+A` or `ControlOrMeta+K` (Meta on
 * macOS): keydown for each part, the key's default editing or activation
 * when nothing prevents it, then keyup in reverse order.
 */
export function press(chord: string, target: Element | null, platform: string): void {
  const parts = chord === "+" ? ["+"] : chord.split(/\+(?!$)/);
  const names = parts.map((part) =>
    part === "ControlOrMeta" ? (platform.startsWith("Mac") ? "Meta" : "Control") : part,
  );
  const key = names.at(-1) as string;
  const modifierKeys = names.slice(0, -1);
  const modifiers = { ...NO_MODIFIERS };
  for (const name of modifierKeys) {
    const flag = MODIFIER_NAMES[name];
    if (!flag) throw new Error(`Unknown modifier: ${name}`);
  }
  const doc = (target ?? document.body).ownerDocument;
  const receiver = (): Element => target ?? deepActiveElement(document) ?? doc.body;
  for (const name of modifierKeys) {
    modifiers[MODIFIER_NAMES[name]] = true;
    dispatchKey(receiver(), "keydown", keyDefinition(name), modifiers);
  }
  const definition = keyDefinition(key);
  const shifted =
    modifiers.shift && definition.text && definition.text.length === 1
      ? definition.text.toUpperCase()
      : definition.text;
  const effective = { ...definition, key: shifted && /^[a-z]$/i.test(definition.key) ? shifted : definition.key };
  const element = receiver();
  const allowed = dispatchKey(element, "keydown", effective, modifiers);
  const typesText = effective.text !== undefined && !modifiers.ctrl && !modifiers.meta && !modifiers.alt;
  if (allowed && typesText) {
    const keypressAllowed =
      effective.key === "Enter" || effective.text?.length === 1
        ? dispatchKey(element, "keypress", effective, modifiers)
        : true;
    if (keypressAllowed) defaultKeyAction(element, effective, modifiers);
  } else if (allowed) {
    defaultKeyAction(element, effective, modifiers, true);
  }
  dispatchKey(receiver(), "keyup", effective, modifiers);
  for (const name of modifierKeys.reverse()) {
    modifiers[MODIFIER_NAMES[name]] = false;
    dispatchKey(receiver(), "keyup", keyDefinition(name), modifiers);
  }
}

/** User-perceived characters: an emoji sequence is one key, not several code points. */
function graphemes(text: string): string[] {
  return Array.from(new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text), (part) => part.segment);
}

/** Types text character by character, as `press` would. */
export function type(text: string, target: Element | null, platform: string): void {
  for (const char of graphemes(text)) press(char === "\n" ? "Enter" : char, target, platform);
}

function dispatchKey(target: Element, kind: string, definition: KeyDefinition, modifiers: Modifiers): boolean {
  const { KeyboardEvent } = constructors(target);
  const event = new KeyboardEvent(kind, {
    bubbles: true,
    cancelable: true,
    composed: true,
    key: definition.key,
    code: definition.code,
    location: 0,
    altKey: modifiers.alt,
    ctrlKey: modifiers.ctrl,
    metaKey: modifiers.meta,
    shiftKey: modifiers.shift,
    repeat: false,
  });
  // Legacy properties some listeners still read.
  for (const property of ["keyCode", "which"] as const) {
    Object.defineProperty(event, property, {
      get: () => (kind === "keypress" ? (definition.text?.charCodeAt(0) ?? 0) : definition.keyCode),
    });
  }
  if (kind === "keypress") Object.defineProperty(event, "charCode", { get: () => definition.text?.charCodeAt(0) ?? 0 });
  return target.dispatchEvent(event);
}

function defaultKeyAction(
  element: Element,
  definition: KeyDefinition,
  modifiers: Modifiers,
  commandOnly = false,
): void {
  const doc = element.ownerDocument;
  const editable = isTextEditable(element);
  const key = definition.key;
  if (key === "Tab" && !modifiers.ctrl && !modifiers.meta && !modifiers.alt) {
    navigate(element, modifiers.shift);
    return;
  }
  if (editable) {
    if (key === "Backspace") doc.execCommand("delete");
    else if (key === "Delete") doc.execCommand("forwardDelete");
    else if (key === "Enter") {
      if (element.localName === "textarea" || (element as HTMLElement).isContentEditable)
        doc.execCommand("insertLineBreak");
      else submitImplicitly(element);
    } else if (!commandOnly && definition.text) doc.execCommand("insertText", false, definition.text);
    return;
  }
  // Activation behavior of buttons and links.
  if ((key === "Enter" || key === " ") && isElement(element)) {
    const tag = element.localName;
    const activates =
      tag === "button" ||
      (tag === "a" && key === "Enter" && element.hasAttribute("href")) ||
      (tag === "input" &&
        ["button", "submit", "reset", "checkbox", "radio"].includes((element as HTMLInputElement).type)) ||
      (key === "Enter" && ["button", "link"].includes(element.getAttribute("role") ?? ""));
    if (activates) (element as HTMLElement).click();
  }
}

function isTextEditable(element: Element): boolean {
  if ((element as HTMLElement).isContentEditable) return true;
  if (element.localName === "textarea") return !(element as HTMLTextAreaElement).readOnly;
  if (element.localName !== "input") return false;
  const input = element as HTMLInputElement;
  return !input.readOnly && ["", "text", "search", "email", "tel", "url", "password", "number"].includes(input.type);
}

function submitImplicitly(element: Element): void {
  const form = (element as HTMLInputElement).form;
  if (!form) return;
  if (typeof form.requestSubmit === "function") form.requestSubmit();
  else form.submit();
}
