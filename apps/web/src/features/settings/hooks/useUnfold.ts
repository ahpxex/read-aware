/**
 * A list that shows its first few and, asked, all of them right where it is.
 * The words that unfold it and those that fold it stand in two places, so the
 * keyboard's focus goes from one to the other; folding a list the reader is far down in
 * brings it back into view, since the page under them just became shorter.
 */
import { useLayoutEffect, useRef, useState, type MouseEvent } from "react";

export function useUnfold() {
  const [open, setOpen] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  /** For whichever of the two is on the page. */
  const toggleRef = useRef<HTMLButtonElement>(null);
  const pressed = useRef<"keyboard" | "pointer" | null>(null);

  useLayoutEffect(() => {
    const by = pressed.current;
    if (by === null) return;
    pressed.current = null;
    // After a pointer it would only draw a focus ring no one asked for.
    if (by === "keyboard") toggleRef.current?.focus({ preventScroll: true });
    if (!open) listRef.current?.scrollIntoView({ block: "nearest" });
  }, [open]);

  const toggle = (event: MouseEvent) => {
    // A press of a key counts no clicks.
    pressed.current = event.detail === 0 ? "keyboard" : "pointer";
    setOpen(!open);
  };
  return { open, toggle, listRef, toggleRef };
}
