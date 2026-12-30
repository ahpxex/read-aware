import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from "react";
import { cn } from "./lib/cn";

type TextFieldProps = {
  label: string;
  helperText?: ReactNode;
  error?: string;
  leadingIcon?: ReactNode;
  /** Decorative trailing icon; does not receive pointer events. */
  trailingIcon?: ReactNode;
  /** Interactive control rendered at the trailing edge of the field. */
  trailingAction?: ReactNode;
  /** "row" is the control of a `SettingsRow`: a short value in the row's own type size, at the trailing edge. */
  variant?: "underline" | "outlined" | "row";
  /** Keep the label for assistive technology only, e.g. when a heading is edited in place. */
  hideLabel?: boolean;
  /**
   * `display` sets the value in the serif display face, for editing a title
   * in place; `code` in the monospace face, for a value copied character by
   * character (a key, a code).
   */
  textSize?: "body" | "display" | "code";
} & Omit<InputHTMLAttributes<HTMLInputElement>, "id">;

export const TextField = forwardRef<HTMLInputElement, TextFieldProps>(function TextField(
  {
    label,
    helperText,
    error,
    leadingIcon,
    trailingIcon,
    trailingAction,
    variant = "underline",
    hideLabel = false,
    textSize = "body",
    className,
    ...props
  },
  ref,
) {
  const id = useId();
  const hasError = !!error;

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      {label && (
        <label
          htmlFor={id}
          className={cn(
            "font-sans text-label font-medium",
            hasError ? "text-danger" : "text-fg-muted",
            hideLabel && "sr-only",
          )}
        >
          {label}
        </label>
      )}
      <div className="relative flex items-center">
        {leadingIcon && (
          <span
            className={cn("pointer-events-none absolute text-fg-subtle", variant === "outlined" ? "left-3" : "left-0")}
          >
            {leadingIcon}
          </span>
        )}
        <input
          ref={ref}
          id={id}
          aria-invalid={hasError || undefined}
          aria-describedby={hasError ? `${id}-error` : helperText ? `${id}-helper` : undefined}
          className={cn(
            "w-full bg-transparent text-fg outline-none placeholder:text-fg-subtle",
            textSize === "display"
              ? "font-serif text-2xl"
              : textSize === "code"
                ? cn("font-mono", variant === "row" ? "text-caption" : "text-base")
                : variant === "row"
                  ? "font-sans text-label pointer-coarse:text-sm"
                  : "font-sans text-base",
            variant === "underline" &&
              cn(
                "border-b pt-2 pb-2",
                hasError ? "border-danger/60 focus:border-danger" : "border-border focus:border-fg",
              ),
            variant === "outlined" &&
              cn(
                "rounded-control border px-3 py-2",
                hasError ? "border-danger/60 focus:border-danger" : "border-border focus:border-fg",
              ),
            // The room around the words is not the row's (see Select's row).
            variant === "row" &&
              cn(
                "-my-1 rounded-none border-b py-1 text-right tabular-nums",
                hasError ? "border-danger/60 focus:border-danger" : "border-border-strong focus:border-fg",
              ),
            leadingIcon && (variant === "underline" ? "pl-6" : "pl-9"),
            (trailingIcon || trailingAction) &&
              (variant === "outlined" ? "pr-10" : variant === "row" ? "pr-7" : "pr-8"),
          )}
          {...props}
        />
        {trailingIcon && (
          <span
            className={cn(
              "pointer-events-none absolute text-fg-subtle",
              variant === "outlined" ? "right-3" : "right-0",
            )}
          >
            {trailingIcon}
          </span>
        )}
        {trailingAction && (
          // Under a line alone, the button's icon ends where the line does.
          <span className={cn("absolute", variant === "outlined" ? "right-1" : "-right-1.5")}>{trailingAction}</span>
        )}
      </div>
      {hasError && (
        <p
          id={`${id}-error`}
          className={cn("text-danger", variant === "row" ? "text-right text-caption" : "text-label")}
        >
          {error}
        </p>
      )}
      {!hasError && helperText && (
        <p id={`${id}-helper`} className="text-label text-fg-muted">
          {helperText}
        </p>
      )}
    </div>
  );
});
