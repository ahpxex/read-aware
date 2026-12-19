/**
 * Keyboard shortcuts of the annotating page. Single letters act only when no
 * text field has focus, no modifier is held and no IME composition is under
 * way, so typing a Chinese note never fires one. Inside the note field,
 * ⌘/Ctrl+Enter moves on and Escape leaves the field.
 */
import { useEffect, useLayoutEffect, useRef } from "react";

export interface AnnotationKeyHandlers {
  next(): void;
  previous(): void;
  pass(): void;
  fail(): void;
  defer(): void;
  toggleExclusion(): void;
  focusNote(): void;
  /** ⌘/Ctrl+Enter in the note: done with this trace. */
  submitNote(): void;
}

export const ANNOTATION_KEYS: ReadonlyArray<{ keys: string[]; label: string }> = [
  { keys: ["P"], label: "通过" },
  { keys: ["F"], label: "不通过（并写原因）" },
  { keys: ["D"], label: "待定" },
  { keys: ["X"], label: "排除" },
  { keys: ["E"], label: "写备注" },
  { keys: ["J"], label: "下一条" },
  { keys: ["K"], label: "上一条" },
  { keys: ["⌘", "↵"], label: "备注写完，下一条" },
  { keys: ["Esc"], label: "离开备注框" },
];

const NON_TEXT_INPUTS = new Set(["checkbox", "radio", "button", "submit", "reset", "range", "color", "file"]);

/**
 * Focus where a letter key belongs to the control: a text field, or an open
 * listbox (typeahead). A checkbox, a button or a closed select keeps the
 * shortcuts working after a click.
 */
export function ownsKeys(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.tagName === "TEXTAREA" || target.tagName === "SELECT") return true;
  if (target instanceof HTMLInputElement) return !NON_TEXT_INPUTS.has(target.type);
  return target.getAttribute("role") === "combobox" && target.getAttribute("aria-expanded") === "true";
}

export function useAnnotationKeys(handlers: AnnotationKeyHandlers, enabled: boolean): void {
  const ref = useRef(handlers);
  useLayoutEffect(() => {
    ref.current = handlers;
  });

  useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      // 229: the keyCode browsers report for keys an IME is consuming.
      if (event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      const inText = ownsKeys(event.target);
      if (inText) {
        if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
          event.preventDefault();
          ref.current.submitNote();
        } else if (event.key === "Escape" && event.target instanceof HTMLElement) {
          event.target.blur();
        }
        return;
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const action: Record<string, (() => void) | undefined> = {
        j: ref.current.next,
        n: ref.current.next,
        k: ref.current.previous,
        p: ref.current.pass,
        f: ref.current.fail,
        d: ref.current.defer,
        x: ref.current.toggleExclusion,
        e: ref.current.focusNote,
      };
      const run = action[event.key.toLowerCase()];
      if (!run) return;
      event.preventDefault();
      run();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}
