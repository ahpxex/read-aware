import { forwardRef, type ReactNode } from "react";
import { cn } from "./lib/cn";

type NavItemProps = {
  active?: boolean;
  /** Shown but not available right now (a page its owner turned off). */
  disabled?: boolean;
  onClick?: () => void;
  /** Stands over the label, for a bar of destinations (a phone's, at the bottom); the item then fills its slot. */
  icon?: ReactNode;
  children: ReactNode;
  className?: string;
};

export const NavItem = forwardRef<HTMLButtonElement, NavItemProps>(function NavItem(
  { active, disabled = false, onClick, icon, children, className },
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
        "bg-transparent font-sans font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg",
        icon
          ? "flex h-full w-full min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-eyebrow"
          : "p-0 pb-[calc(theme(spacing.4)+1px)] -mb-[calc(theme(spacing.4)+1px)] text-sm",
        active ? "text-fg" : disabled ? "cursor-default opacity-50 text-fg-subtle" : "text-fg-subtle hover:text-fg",
        className,
      )}
    >
      {icon ? (
        <>
          {icon}
          <span className="max-w-full truncate">{children}</span>
        </>
      ) : (
        children
      )}
    </button>
  );
});

NavItem.displayName = "NavItem";
