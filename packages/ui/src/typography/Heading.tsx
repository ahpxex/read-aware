import { type ElementType, type ComponentPropsWithRef } from "react";
import { cn } from "../lib/cn";

/** A page's own title is in the face of the books; a heading inside the page is in the face of its text. */
const sizeClasses = {
  lg: "font-sans text-lg font-semibold",
  "2xl": "font-serif text-2xl font-normal leading-tight",
  "3xl": "font-serif text-3xl font-normal leading-tight",
} as const;

type HeadingSize = keyof typeof sizeClasses;

type HeadingProps<T extends ElementType = "h2"> = {
  as?: T;
  size?: HeadingSize;
} & Omit<ComponentPropsWithRef<T>, "as" | "size">;

export function Heading<T extends ElementType = "h2">({ as, size = "2xl", className, ...props }: HeadingProps<T>) {
  const Tag = (as || "h2") as ElementType;
  return <Tag className={cn("text-balance tracking-tight text-fg", sizeClasses[size], className)} {...props} />;
}
