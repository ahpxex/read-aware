import type { ComponentPropsWithRef } from "react";
import { SelectCaret, titleTriggerClassName } from "./lib/select-trigger";

type TitleButtonProps = Omit<ComponentPropsWithRef<"button">, "type" | "className" | "aria-expanded"> & {
  /** What it opens is open. */
  open: boolean;
};

/**
 * A page's title that opens a list the page draws itself, such as a `Palette`
 * dropped from it (`anchorRef`). It looks as the title a `Select` draws
 * (`variant="title"`), which is the one to use for a plain choice.
 */
export function TitleButton({ open, children, ...props }: TitleButtonProps) {
  return (
    <button type="button" aria-haspopup="dialog" aria-expanded={open} className={titleTriggerClassName} {...props}>
      <span className="truncate">{children}</span>
      <SelectCaret open={open} size={14} />
    </button>
  );
}
