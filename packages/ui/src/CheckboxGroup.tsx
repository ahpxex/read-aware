import { useId } from "react";
import { Checkbox } from "./Checkbox";
import { cn } from "./lib/cn";

type CheckboxGroupOption<T extends string | number> = {
  value: T;
  label: string;
  description?: string;
};

type CheckboxGroupProps<T extends string | number> = {
  /** Visible legend naming the group. */
  label?: string;
  /** Accessible name when the visible legend is omitted. */
  ariaLabel?: string;
  /** The selected option values; order does not matter. */
  value: readonly T[];
  options: CheckboxGroupOption<T>[];
  /** Receives the new selection in option order, each value once. */
  onChange: (value: T[]) => void;
  helperText?: string;
  error?: string;
  disabled?: boolean;
  /** `inline` wraps short options into rows, such as weekdays; `list` stacks one per line. */
  layout?: "inline" | "list";
  className?: string;
};

/**
 * Several options at once: one labelled group of checkboxes. ChoiceGroup is
 * its single-pick sibling and shares its legend; the error and helper text
 * describe the whole group, so they sit under it rather than under one box.
 */
export function CheckboxGroup<T extends string | number>({
  label,
  ariaLabel,
  value,
  options,
  onChange,
  helperText,
  error,
  disabled = false,
  layout = "inline",
  className,
}: CheckboxGroupProps<T>) {
  const id = useId();
  const selected = new Set<T>(value);
  const toggle = (option: T, checked: boolean) => {
    const next = new Set(selected);
    if (checked) next.add(option);
    else next.delete(option);
    onChange(options.map((entry) => entry.value).filter((entry) => next.has(entry)));
  };
  const note = error ? `${id}-error` : helperText ? `${id}-helper` : undefined;

  return (
    <fieldset
      aria-label={ariaLabel}
      disabled={disabled}
      className={cn("min-w-0 disabled:opacity-50", className)}
      aria-invalid={error ? true : undefined}
      aria-describedby={note}
    >
      {/* Floated for the same WebKit legend gap ChoiceGroup works around. */}
      {label && (
        <legend
          className={cn(
            "float-left mb-2 w-full font-sans text-[13px] font-medium",
            error ? "text-red-700 dark:text-red-400" : "text-fg-muted",
          )}
        >
          {label}
        </legend>
      )}
      <div className={cn("clear-both", layout === "list" ? "flex flex-col gap-2" : "flex flex-wrap gap-x-4 gap-y-2")}>
        {options.map((option) => (
          <Checkbox
            key={String(option.value)}
            label={option.label}
            description={option.description}
            checked={selected.has(option.value)}
            onChange={(event) => toggle(option.value, event.target.checked)}
          />
        ))}
      </div>
      {error && (
        <p id={`${id}-error`} className="mt-2 text-[11px] leading-tight text-red-700">
          {error}
        </p>
      )}
      {!error && helperText && (
        <p id={`${id}-helper`} className="mt-2 text-[11px] leading-tight text-fg-muted">
          {helperText}
        </p>
      )}
    </fieldset>
  );
}
