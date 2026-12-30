import { useState, type ReactNode } from "react";
import { cn } from "./lib/cn";
import { SettingsRow } from "./SettingsRow";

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
  /** `row` is one line of a settings list: the label leading, the samples at the trailing edge, their names unwritten. */
  layout?: "stacked" | "row";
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
  layout = "stacked",
  disabled = false,
  className,
}: SpecimenGroupProps<T>) {
  const [pointed, setPointed] = useState<T | null>(null);
  const named = options.find((option) => option.value === (pointed ?? value));
  const row = layout === "row";
  const samples = (
    <div
      className={cn(
        "flex",
        // A small sample is a few pixels wide: on a touch screen the room between two makes up a fingertip.
        row
          ? "flex-wrap items-baseline gap-x-3.25 gap-y-2 pointer-coarse:gap-x-7.5 pointer-coarse:gap-y-7"
          : "items-end",
        !row && (spread ? "justify-between" : "gap-x-7"),
      )}
    >
      {row && valueText !== undefined && !options.some((option) => option.value === value) && (
        <span className="font-sans text-label tabular-nums text-fg pointer-coarse:text-sm">{valueText}</span>
      )}
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            aria-label={option.label}
            title={row ? option.label : undefined}
            onClick={() => onChange(option.value)}
            onPointerEnter={(event) => event.pointerType === "mouse" && setPointed(option.value)}
            onPointerLeave={() => setPointed(null)}
            className={cn(
              "inline-flex touch-target leading-none transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg",
              active ? "text-fg" : row ? "text-fg-subtle hover:text-fg" : "text-fg-subtle/80 hover:text-fg",
            )}
          >
            <span
              aria-hidden="true"
              className={cn(
                "relative inline-flex justify-center",
                row ? "pb-1" : "pb-2",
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
  );
  if (row)
    return (
      <fieldset aria-label={label} disabled={disabled} className={cn("min-w-0 disabled:opacity-50", className)}>
        <SettingsRow title={label} control={samples} droppedControl="start" />
      </fieldset>
    );
  return (
    <fieldset aria-label={label} disabled={disabled} className={cn("min-w-0 disabled:opacity-50", className)}>
      <div className="mb-3 flex items-baseline justify-between gap-2 font-sans text-label">
        <span className="font-medium text-fg-muted">{label}</span>
        <span className={cn("truncate", pointed && pointed !== value ? "text-fg-subtle" : "text-fg")}>
          {named?.label ?? valueText}
        </span>
      </div>
      {samples}
    </fieldset>
  );
}
