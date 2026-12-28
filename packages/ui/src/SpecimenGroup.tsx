import { useState, type ReactNode } from "react";
import { cn } from "./lib/cn";

type SpecimenOption<T extends string> = {
  value: T;
  /** The choice's name: shown beside the label, and what assistive technology reads. */
  label: string;
  /** What the choice looks like: a character at its size or weight, lines at their spacing. */
  specimen: ReactNode;
};

type SpecimenGroupProps<T extends string> = {
  label: string;
  value: T;
  options: SpecimenOption<T>[];
  onChange: (value: T) => void;
  /** What the label names while no option is the value. */
  valueText?: string;
  /** Fill the row, the first choice at its start and the last at its end. */
  spread?: boolean;
  disabled?: boolean;
  className?: string;
};

/**
 * A single choice made by looking: each option stands on the page as a sample
 * of itself, in pale ink; the chosen one is in full ink over ChoiceGroup's
 * hairline. The name of the choice sits beside the label, and follows the
 * pointer, so a sample can be read before it is picked.
 */
export function SpecimenGroup<T extends string>({
  label,
  value,
  options,
  onChange,
  valueText,
  spread = false,
  disabled = false,
  className,
}: SpecimenGroupProps<T>) {
  const [pointed, setPointed] = useState<T | null>(null);
  const named = options.find((option) => option.value === (pointed ?? value));
  return (
    <fieldset aria-label={label} disabled={disabled} className={cn("min-w-0 disabled:opacity-50", className)}>
      <div className="mb-3 flex items-baseline justify-between gap-2 font-sans text-[13px] leading-5">
        <span className="font-medium text-fg-muted">{label}</span>
        <span className={cn("truncate", pointed && pointed !== value ? "text-fg-subtle" : "text-fg")}>
          {named?.label ?? valueText}
        </span>
      </div>
      <div className={cn("flex items-end", spread ? "justify-between" : "gap-x-7")}>
        {options.map((option) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              aria-label={option.label}
              onClick={() => onChange(option.value)}
              onPointerEnter={(event) => event.pointerType === "mouse" && setPointed(option.value)}
              onPointerLeave={() => setPointed(null)}
              className={cn(
                "inline-flex touch-target leading-none transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg",
                active ? "text-fg" : "text-fg-subtle/80 hover:text-fg",
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "relative inline-flex justify-center pb-2",
                  "after:absolute after:inset-x-0 after:bottom-0 after:h-px after:transition-colors",
                  active ? "after:bg-fg" : "after:bg-transparent",
                )}
              >
                {option.specimen}
              </span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
