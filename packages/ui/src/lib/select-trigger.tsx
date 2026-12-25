import { CaretDown } from "@phosphor-icons/react";
import { cn } from "./cn";

/** The button a page's title is while it opens a list: a `Select`'s, or one the page draws itself (`TitleButton`). */
export const titleTriggerClassName =
  "flex h-9 max-w-full touch-target items-center rounded-control bg-transparent text-left font-serif text-xl text-fg outline-none focus-visible:ring-1 focus-visible:ring-fg";

/** What tells that a title, or a field, opens a list; it turns over while the list is open. */
export function SelectCaret({ open, size = 16 }: { open: boolean; size?: number }) {
  return (
    <CaretDown
      size={size}
      weight="bold"
      aria-hidden="true"
      className={cn("ml-2 shrink-0 text-fg-subtle transition-transform", open && "rotate-180")}
    />
  );
}
