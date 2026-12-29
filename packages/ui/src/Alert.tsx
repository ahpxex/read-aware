import { type ReactNode } from "react";
import { cn } from "./lib/cn";

type AlertProps = {
  variant?: "default" | "destructive" | "success";
  title?: string;
  children: ReactNode;
  action?: ReactNode;
  /**
   * `alert` (the default) announces the message the moment it appears, for
   * failures and outcomes the reader is waiting on. `note` sets apart standing
   * content that is read in place, such as a release's notice, which a screen
   * reader should reach in order rather than have interrupt.
   */
  role?: "alert" | "note";
  className?: string;
};

// The same looks as Toast's, for the same reasons.
const variantClasses = {
  default: "border-border text-fg-muted",
  destructive: "border-border-strong bg-fill/60 text-fg-muted",
  success: "border-border text-fg-muted",
};

const titleClasses = {
  default: "text-fg",
  destructive: "text-danger",
  success: "text-fg",
};

export function Alert({ variant = "default", title, children, action, role = "alert", className }: AlertProps) {
  return (
    <div
      role={role}
      className={cn(
        "flex items-start gap-3 rounded-surface border px-4 py-3 text-sm",
        variantClasses[variant],
        className,
      )}
    >
      <div className="flex-1">
        {title && <p className={cn("mb-1 font-medium", titleClasses[variant])}>{title}</p>}
        <div>{children}</div>
      </div>
      {action && <div className="shrink-0">{action}</div>}
    </div>
  );
}
