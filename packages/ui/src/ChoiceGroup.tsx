import { useId, type ReactNode } from "react";
import { Check } from "@phosphor-icons/react";
import { cn } from "./lib/cn";
import { ChoiceTrack } from "./ChoiceTrack";
import { SettingsRow } from "./SettingsRow";

type ChoiceOption<T extends string> = {
  value: T;
  label: string;
  icon?: ReactNode;
};

type ChoiceGroupProps<T extends string> = {
  /** Optional eyebrow label above the choices. */
  label?: string;
  /** Accessible name when the visible legend is omitted. */
  ariaLabel?: string;
  value: T;
  options: ChoiceOption<T>[];
  disabled?: boolean;
  onChange: (value: T) => void;
  className?: string;
  error?: string;
  /** `inline` reads as a row of words under the label; `row` is one line of a
   * settings list, the label leading and the words at the trailing edge, set
   * apart from the next by room rather than a rule; `list` stacks full-width
   * rows and checks the active one, for longer option sets in narrow menus;
   * `track` fills the row, each choice a share of one line under the label, for
   * a panel of settings: the bar over the chosen one can be dragged. */
  layout?: "inline" | "row" | "list" | "track";
  /** `row` only: what the choice is about, behind a mark after the label (`SettingsRow`'s `hint`). */
  hint?: string;
  /** `track` only: what stands at the label's trailing edge while no option is the value. */
  valueText?: string;
};

/**
 * A quiet, single-select control: choices read as plain text, the active one
 * marked by weight + a hairline underline rather than a filled pill. Typography
 * carries the state — no boxes, no fills.
 */
export function ChoiceGroup<T extends string>({
  label,
  ariaLabel,
  value,
  options,
  disabled = false,
  onChange,
  className,
  error,
  layout = "inline",
  hint,
  valueText,
}: ChoiceGroupProps<T>) {
  const id = useId();
  const row = layout === "row";
  const track = layout === "track";
  const choices = track ? (
    <ChoiceTrack
      label={label}
      value={value}
      options={options}
      onChange={onChange}
      disabled={disabled}
      valueText={valueText}
    />
  ) : (
    <div
      className={cn(
        "clear-both",
        layout === "list"
          ? "-mx-1.5 flex flex-col"
          : // On a touch screen the rows stand a fingertip apart, so that no choice's reach lies over the row above.
            "flex flex-wrap items-center gap-y-2 pointer-coarse:gap-y-4.5",
        layout === "inline" && "gap-x-6",
        row && "gap-x-4 @md:gap-x-8",
      )}
    >
      {options.map((option) => {
        const active = option.value === value;
        if (layout === "list")
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(option.value)}
              className={cn(
                "flex items-center justify-between gap-2 rounded-control px-1.5 py-1.5 text-left font-sans text-sm transition-colors pointer-coarse:py-3 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg",
                active ? "font-medium text-fg" : "text-fg-muted hover:bg-fg/5 hover:text-fg",
              )}
            >
              <span className="flex items-center gap-1.5">
                {option.icon && (
                  <span aria-hidden="true" className="flex h-4 w-4 items-center justify-center">
                    {option.icon}
                  </span>
                )}
                {option.label}
              </span>
              {active && <Check size={14} weight="bold" aria-hidden="true" className="text-fg-muted" />}
            </button>
          );
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "group/choice inline-flex touch-target font-sans text-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg",
              // Short words share one width, so the choices of the rows of a list stand in columns, counted from
              // the trailing edge. The first has none to line up with, and starts where a dropped line does.
              row && "justify-end not-first:min-w-14",
              active ? "text-fg" : "text-fg-subtle hover:text-fg-muted",
            )}
          >
            {/* The underline belongs to the words, not to the button, whose own `::after` is its touch reach. */}
            <span
              className={cn(
                "relative inline-flex items-center gap-1.5",
                // Beside a label the words keep level with it, so the underline's room is matched above.
                row ? "py-1" : "pb-1.5",
                // Hairline underline that only renders under the active choice.
                "after:absolute after:inset-x-0 after:bottom-0 after:h-px after:rounded-full after:transition-colors",
                active ? "after:bg-fg" : "after:bg-transparent",
              )}
            >
              {option.icon && (
                <span aria-hidden="true" className="flex h-4 w-4 items-center justify-center">
                  {option.icon}
                </span>
              )}
              {option.label}
            </span>
          </button>
        );
      })}
    </div>
  );
  return (
    <fieldset
      aria-label={ariaLabel ?? (row ? label : undefined)}
      disabled={disabled}
      className={cn("min-w-0 disabled:opacity-50", row && "@container py-3 first:pt-0 last:pb-0", className)}
      aria-invalid={error ? true : undefined}
      aria-describedby={error ? `${id}-error` : undefined}
    >
      {/* Floated so it lays out as an ordinary block: WebKit counts a rendered
          legend's height twice when the fieldset is a flex item, opening a
          gap under every group in a flex column. Still the fieldset's name. */}
      {label && !row && !track && (
        <legend className="float-left mb-2 w-full font-sans text-label font-medium text-fg-muted">{label}</legend>
      )}
      {row ? (
        <SettingsRow className="gap-x-4 py-0" title={label} hint={hint} control={choices} droppedControl="start" />
      ) : (
        choices
      )}
      {error && (
        <p id={`${id}-error`} className="mt-1 text-label text-danger">
          {error}
        </p>
      )}
    </fieldset>
  );
}
