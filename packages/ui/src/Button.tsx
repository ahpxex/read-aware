import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "./lib/cn";

// A drawn button holds one line of words, which is what its height has room
// for: where a row of buttons is too narrow, the row wraps.
const variantClasses = {
  solid: "touch-target whitespace-nowrap bg-fg text-inverse-fg px-4 hover:bg-fg/90 active:bg-fg/80",
  outline:
    "touch-target whitespace-nowrap border border-border-strong text-fg px-4 hover:border-fg-subtle hover:bg-fg/5 active:bg-fg/10",
  ghost: "touch-target whitespace-nowrap text-fg-muted px-4 hover:text-fg hover:bg-fg/5 active:bg-fg/10",
  link: "touch-target text-fg p-0 hover:text-fg-muted underline-offset-4 hover:underline",
  danger:
    "touch-target whitespace-nowrap bg-danger-fill text-white px-4 hover:bg-danger-fill/90 active:bg-danger-fill/80",
  // Offers something destructive beside what the page is for; `danger` is the
  // answer to the question that follows, or the one thing its row does.
  "danger-outline":
    "touch-target whitespace-nowrap border border-border-strong text-danger px-4 hover:border-danger hover:bg-danger/5 active:bg-danger/10",
} as const;

const sizeClasses = {
  // The button at the end of a `SettingsRow`, in the row's own type size.
  xs: "text-label h-7 gap-1.5 pointer-coarse:h-8 pointer-coarse:text-sm",
  sm: "text-sm h-8 gap-1.5",
  md: "text-sm h-9 gap-2",
  lg: "text-base h-10 gap-2",
} as const;

type ButtonProps = {
  variant?: keyof typeof variantClasses;
  size?: keyof typeof sizeClasses;
} & ButtonHTMLAttributes<HTMLButtonElement>;

/**
 * The Button look as a class string, for elements that must render as
 * something other than <button> (a DropdownMenu trigger span, a link styled
 * as a button). One source of truth — hand-copied button styles drift.
 */
export function buttonClassName(options?: {
  variant?: keyof typeof variantClasses;
  size?: keyof typeof sizeClasses;
  className?: string;
}): string {
  return cn(
    // Rounded like the menus, popovers and fields around them.
    "inline-flex items-center justify-center rounded-control font-sans font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg disabled:pointer-events-none disabled:opacity-40",
    variantClasses[options?.variant ?? "solid"],
    sizeClasses[options?.size ?? "md"],
    options?.size === "xs" && options.variant !== "link" && "px-3",
    options?.className,
  );
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = "solid", size = "md", className, type = "button", ...props },
  ref,
) {
  // oxlint-disable-next-line react/button-has-type -- the caller's type, "button" unless it says otherwise
  return <button ref={ref} type={type} className={buttonClassName({ variant, size, className })} {...props} />;
});
