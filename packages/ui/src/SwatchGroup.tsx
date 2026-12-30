import { useId, useRef } from "react";
import { cn } from "./lib/cn";
import { useNamesFit } from "./lib/use-names-fit";
import { SettingsRow } from "./SettingsRow";

/** The two colors a swatch paints: its fill and the "Aa" set on it. */
export type SwatchColors = { background: string; foreground: string };

type SwatchOption<T extends string> = {
  value: T;
  label: string;
  colors: SwatchColors;
  /** A second pair painted on the right half, for a choice that follows
   *  something else (a page color that tracks light / dark mode). */
  alternate?: SwatchColors;
};

type SwatchGroupProps<T extends string> = {
  /** Optional label above the swatches. */
  label?: string;
  /** Accessible name when the visible label is omitted. */
  ariaLabel?: string;
  value: T;
  options: SwatchOption<T>[];
  disabled?: boolean;
  /** Names under the swatches. Off, the name is only announced (and shown
   *  on hover), for a row whose colors speak for themselves. */
  showLabels?: boolean;
  /** Spread the swatches across the row's width instead of packing them at
   *  its start, a little smaller where that lets all of them in (a row that
   *  still overflows scrolls either way). Names that have no
   *  room between the circles give way to the chosen one's, beside the label. */
  spread?: boolean;
  /** `row` is one line of a settings list: the label leading, small circles and the chosen one's name at the
   *  trailing edge. */
  layout?: "swatches" | "row";
  onChange: (value: T) => void;
  className?: string;
};

/** A swatch's circle, the least a crowded spread row makes of it and leaves between two, and what
 *  such a row reaches over its panel's margin on each side (px). */
const CIRCLE = 44;
const LEAST_CIRCLE = 36;
const LEAST_GAP = 8;
const MARGIN = 16;

/**
 * A single-select row of color swatches, each a circle showing "Aa" in the
 * choice's own colors with its name beneath: for picking a color scheme by
 * how it looks rather than what it is called. The row scrolls sideways when
 * there are more swatches than fit. Selection is a ring, like ChoiceGroup's
 * underline: no fills beyond the swatches themselves.
 */
export function SwatchGroup<T extends string>({
  label,
  ariaLabel,
  value,
  options,
  disabled = false,
  showLabels = true,
  spread = false,
  layout = "swatches",
  onChange,
  className,
}: SwatchGroupProps<T>) {
  const id = useId();
  const row = useRef<HTMLDivElement>(null);
  const fit = useNamesFit(
    row,
    options.map((option) => option.label).join("\n"),
    // From the middle of one circle to the next, less some air; never less than the least gap leaves.
    (width) => Math.max(LEAST_CIRCLE + LEAST_GAP, (width - 2 * MARGIN - CIRCLE) / Math.max(1, options.length - 1)) - 4,
    spread && showLabels && label !== undefined && layout === "swatches",
  );
  const chosen = options.find((option) => option.value === value);
  if (layout === "row")
    return (
      <fieldset
        aria-label={label ?? ariaLabel}
        disabled={disabled}
        className={cn("min-w-0 disabled:opacity-50", className)}
      >
        <SettingsRow
          title={label ?? ariaLabel}
          droppedControl="start"
          control={
            <div className="flex max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-1.5 pointer-coarse:gap-x-4">
              {chosen && (
                // The pressed button says it already.
                <span aria-hidden="true" className="mr-1 font-sans text-label text-fg-muted pointer-coarse:text-sm">
                  {chosen.label}
                </span>
              )}
              {options.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={option.value === value}
                  aria-label={option.label}
                  title={option.label}
                  onClick={() => onChange(option.value)}
                  className={cn(
                    "touch-target rounded-full border p-0.5 transition-colors focus-visible:outline-1 focus-visible:outline-offset-2 focus-visible:outline-fg",
                    option.value === value ? "border-fg" : "border-transparent hover:border-control",
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="relative block size-4.5 overflow-hidden rounded-full border border-border-strong pointer-coarse:size-6"
                    style={{ backgroundColor: option.colors.background }}
                  >
                    {option.alternate && (
                      <span
                        className="absolute inset-y-0 right-0 w-1/2"
                        style={{ backgroundColor: option.alternate.background }}
                      />
                    )}
                  </span>
                </button>
              ))}
            </div>
          }
        />
      </fieldset>
    );
  return (
    <fieldset
      aria-label={label ? undefined : ariaLabel}
      aria-labelledby={label ? `${id}-label` : undefined}
      disabled={disabled}
      className={cn("min-w-0 disabled:opacity-50", className)}
    >
      {label && (
        // Floated for the same WebKit flex-item legend gap as ChoiceGroup.
        <legend className="float-left mb-2 flex w-full items-baseline justify-between gap-3 font-sans text-label">
          <span id={`${id}-label`} className="font-medium text-fg-muted">
            {label}
          </span>
          {!fit && chosen && (
            // The pressed button says it already.
            <span aria-hidden="true" className="truncate text-fg">
              {chosen.label}
            </span>
          )}
        </legend>
      )}
      {/* Vertical padding leaves room for the selection outline inside the
          scroller, which would otherwise clip it. No scrollbar: a swatch cut
          off at the edge is the cue that the row goes on. */}
      <div
        ref={row}
        className={cn(
          "clear-both flex overflow-x-auto py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
          // Spread, a name at either end may reach past its circle, over the panel's own margin.
          spread ? "-mx-4 justify-between gap-2 px-4" : "-mx-1 gap-3 px-1",
        )}
      >
        {options.map((option) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              aria-label={showLabels ? undefined : option.label}
              title={showLabels ? undefined : option.label}
              onClick={() => onChange(option.value)}
              className={cn(
                "group/swatch flex flex-col items-center gap-1.5 focus-visible:outline-none",
                // Spread, the circles themselves stand at the row's ends; a name may be wider than its circle.
                spread ? "w-11 min-w-9" : cn("shrink-0", showLabels ? "w-16" : "w-11"),
              )}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "relative flex aspect-square w-full max-w-11 items-center justify-center overflow-hidden rounded-full border border-border-strong",
                  // An outline, not a ring: its offset gap stays see-through,
                  // so it reads on whatever surface hosts the group.
                  "outline-offset-2 group-focus-visible/swatch:outline-1 group-focus-visible/swatch:outline-fg",
                  active && "outline-2 outline-fg",
                )}
                style={{ backgroundColor: option.colors.background }}
              >
                {option.alternate && (
                  <span
                    className="absolute inset-y-0 right-0 w-1/2"
                    style={{ backgroundColor: option.alternate.background }}
                  />
                )}
                <span className="relative font-serif text-sm leading-none">
                  <span style={{ color: option.colors.foreground }}>A</span>
                  <span style={{ color: (option.alternate ?? option.colors).foreground }}>a</span>
                </span>
              </span>
              {showLabels && (
                <span
                  data-name=""
                  className={cn(
                    "font-sans text-eyebrow leading-tight",
                    spread ? "whitespace-nowrap" : "max-w-full truncate",
                    !fit && "h-0 w-0 overflow-hidden opacity-0",
                    active ? "text-fg" : "text-fg-subtle",
                  )}
                >
                  {option.label}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
