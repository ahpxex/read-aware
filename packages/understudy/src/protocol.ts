/** Operations the client sends to the page runtime, and their results. */
import type { Selector, TextMatcher } from "./selector";

export type MouseButton = "left" | "middle" | "right";

export type Action =
  | { type: "click"; clickCount?: number; button?: MouseButton; modifiers?: string[]; position?: Point }
  | { type: "hover"; position?: Point }
  | { type: "selectText"; text?: string }
  | { type: "fill"; value: string }
  | { type: "type"; text: string }
  | { type: "press"; key: string }
  | { type: "check"; checked: boolean }
  | { type: "selectOption"; values: string[] }
  | { type: "focus" }
  | { type: "blur" }
  | { type: "scrollIntoView" }
  | { type: "dispatchEvent"; event: string; init?: Record<string, unknown> };

export interface Point {
  x: number;
  y: number;
}

export type Read =
  | { type: "textContent" }
  | { type: "innerText" }
  | { type: "inputValue" }
  | { type: "attribute"; name: string }
  | { type: "boundingBox" }
  | { type: "allInnerTexts" }
  | { type: "isVisible" }
  | { type: "isEnabled" }
  | { type: "isChecked" }
  | { type: "isEditable" }
  | { type: "describe" };

export type Assertion =
  | { type: "visible" }
  | { type: "hidden" }
  | { type: "attached" }
  | { type: "enabled" }
  | { type: "checked" }
  | { type: "focused" }
  | { type: "editable" }
  | { type: "inViewport" }
  | { type: "count"; expected: number }
  | { type: "text"; expected: TextMatcher; contains: boolean }
  | { type: "value"; expected: TextMatcher }
  | { type: "attribute"; name: string; expected: TextMatcher | null };

export type WaitState = "attached" | "detached" | "visible" | "hidden";

export type Operation =
  | { op: "count"; selector: Selector }
  | { op: "wait"; selector: Selector; state: WaitState; timeout: number }
  | { op: "act"; selector: Selector; action: Action; timeout: number; force?: boolean }
  | { op: "read"; selector: Selector; read: Read; timeout: number }
  | { op: "expect"; selector: Selector; assertion: Assertion; not: boolean; timeout: number }
  | { op: "keyboard"; action: { type: "press"; key: string } | { type: "type"; text: string } }
  | { op: "snapshot"; selector?: Selector; timeout: number; maxLines?: number }
  /** Calls the function sent beside the operation with the element and `arg`. */
  | { op: "evaluate"; selector: Selector; arg: unknown; timeout: number };

export type ErrorCode = "timeout" | "strict" | "selector" | "action" | "assertion";

export type Outcome<T = unknown> = { ok: true; value: T } | { ok: false; code: ErrorCode; message: string };

export interface BoundingBox {
  x: number;
  y: number;
  width: number;
  height: number;
}
