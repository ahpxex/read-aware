/**
 * What the two lists of books on the sync page share: the words that show all
 * of a long one in place, and the line under it, which stays in sight for as
 * long as the unfolded list is, with the words that fold it again.
 */
import { forwardRef, type MouseEvent, type ReactNode } from "react";
import { Button } from "@read-aware/ui";
import { cn } from "@read-aware/ui/cn";

type UnfoldButtonProps = {
  open: boolean;
  onClick: (event: MouseEvent) => void;
  className?: string;
  children: ReactNode;
};

export const UnfoldButton = forwardRef<HTMLButtonElement, UnfoldButtonProps>(function UnfoldButton(
  { open, className, ...props },
  ref,
) {
  return (
    <Button
      ref={ref}
      variant="link"
      size="sm"
      aria-expanded={open}
      className={cn("h-auto px-0 underline decoration-border-strong underline-offset-4", className)}
      {...props}
    />
  );
});

/** The line under a list. It holds to the window's edge while the list runs on below. */
export function UnfoldFoot({ open, children }: { open: boolean; children: ReactNode }) {
  return (
    <div
      className={cn(
        "flex items-baseline justify-between gap-6 pt-3",
        // As wide as the focus ring of a cover, which it has to hide as well.
        open &&
          "sticky -bottom-px z-[1] -mx-1 bg-[var(--ra-main-surface-color)] px-1 pb-[calc(0.75rem+var(--ra-safe-bottom))]",
      )}
    >
      {children}
    </div>
  );
}
