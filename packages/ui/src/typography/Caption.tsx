import { type ElementType, type ComponentPropsWithRef } from "react";
import { cn } from "../lib/cn";

type CaptionProps<T extends ElementType = "span"> = {
  as?: T;
} & Omit<ComponentPropsWithRef<T>, "as">;

export function Caption<T extends ElementType = "span">({ as, className, ...props }: CaptionProps<T>) {
  const Tag = (as || "span") as ElementType;
  // The style alone: `text-pretty` would also allow wrapping, and undo a caller's `truncate`.
  return <Tag className={cn("[text-wrap-style:pretty] font-sans text-caption text-fg-muted", className)} {...props} />;
}
