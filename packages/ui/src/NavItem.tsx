import { forwardRef, type ReactNode } from "react";
import { cn } from "./lib/cn";

type NavItemProps = {
  active?: boolean;
  /** Shown but not available right now (a page its owner turned off). */
  disabled?: boolean;
  onClick?: () => void;
  children: ReactNode;
  className?: string;
};

export const NavItem = forwardRef<HTMLButtonElement, NavItemProps>(function NavItem(
  { active, disabled = false, onClick, children, className },
  ref,
) {
  return (
    <button
      ref={ref}
      type="button"
      aria-current={active ? "page" : undefined}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "bg-transparent p-0 pb-[calc(theme(spacing.4)+1px)] -mb-[calc(theme(spacing.4)+1px)] font-sans text-sm font-medium transition-colors outline-none group/nav",
        active ? "text-fg" : disabled ? "cursor-default opacity-50 text-fg-subtle" : "text-fg-subtle hover:text-fg",
        className,
      )}
    >
      {/* The button is as tall as the bar it is in, which would cut a ring around it off: the ring goes round the word. */}
      <span className="rounded-fine outline-offset-2 group-focus-visible/nav:outline-2 group-focus-visible/nav:outline-fg">
        {children}
      </span>
    </button>
  );
});

NavItem.displayName = "NavItem";
