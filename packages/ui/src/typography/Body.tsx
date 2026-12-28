import { type ElementType, type ComponentPropsWithRef } from "react";
import { cn } from "../lib/cn";

/** The body's line height is made for its own size; small text that wraps has a closer one. */
const sizeClasses = {
  sm: "text-sm leading-6",
  base: "text-base",
  lg: "text-lg",
} as const;

type BodySize = keyof typeof sizeClasses;

type BodyProps<T extends ElementType = "p"> = {
  as?: T;
  size?: BodySize;
} & Omit<ComponentPropsWithRef<T>, "as" | "size">;

export function Body<T extends ElementType = "p">({ as, size = "base", className, ...props }: BodyProps<T>) {
  const Tag = (as || "p") as ElementType;
  return <Tag className={cn("font-sans leading-body text-fg", sizeClasses[size], className)} {...props} />;
}
