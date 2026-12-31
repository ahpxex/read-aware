import { useId, type ReactNode } from "react";
import { cn } from "./lib/cn";

type PictureOption<T extends string> = {
  value: T;
  label: string;
  /** A small drawing of what the choice brings, filling its frame. Decoration to a screen reader, which has the name. */
  picture: ReactNode;
};

type PictureChoiceProps<T extends string> = {
  /** What is chosen, which names the group; it may have a link in it. */
  label: ReactNode;
  value: T;
  options: PictureOption<T>[];
  disabled?: boolean;
  onChange: (value: T) => void;
  /** `small` is for more than a few: cards of one size, as many beside each other as fit. */
  size?: "large" | "small";
  className?: string;
};

/**
 * A single choice between a few places or layouts, each shown as a small
 * picture with its name beneath and sharing the row's width: for what is
 * recognised sooner than it is read. The chosen one has a frame of
 * ink. `ChoiceGroup` is for choices that are words.
 */
export function PictureChoice<T extends string>({
  label,
  value,
  options,
  disabled = false,
  onChange,
  size = "large",
  className,
}: PictureChoiceProps<T>) {
  const id = useId();
  return (
    <fieldset
      aria-labelledby={`${id}-label`}
      disabled={disabled}
      className={cn("min-w-0 disabled:opacity-50", className)}
    >
      {/* Floated for the same WebKit flex-item legend gap as ChoiceGroup. */}
      <legend className="float-left mb-3 w-full font-sans text-caption text-fg-subtle">
        <span id={`${id}-label`}>{label}</span>
      </legend>
      <div
        className={cn(
          "clear-both",
          size === "small"
            ? "grid grid-cols-[repeat(auto-fill,minmax(5.25rem,1fr))] gap-x-3 gap-y-3.5"
            : "flex gap-3.5",
        )}
      >
        {options.map((option) => {
          const active = option.value === value;
          return (
            <button
              key={option.value}
              type="button"
              aria-pressed={active}
              onClick={() => onChange(option.value)}
              className="group/picture flex min-w-0 flex-1 flex-col items-center gap-1.75 focus-visible:outline-none"
            >
              <span
                // A drawing, for all the letters it may have in it; the name under it says what it shows.
                role="img"
                aria-hidden="true"
                className={cn(
                  "relative block w-full overflow-hidden rounded-control border border-border-strong transition-colors",
                  size === "small" ? "aspect-3/2" : "aspect-7/3 pointer-coarse:aspect-2/1",
                  // Focus stands off the frame, so it shows around a chosen picture too.
                  "group-focus-visible/picture:outline-2 group-focus-visible/picture:outline-offset-3 group-focus-visible/picture:outline-fg",
                  // Drawn over the picture, so that choosing moves nothing in it.
                  active
                    ? "border-fg after:absolute after:inset-0 after:rounded-control after:border after:border-fg"
                    : "group-hover/picture:border-fg-subtle",
                )}
              >
                {option.picture}
              </span>
              <span
                className={cn(
                  "text-balance text-center font-sans text-caption transition-colors pointer-coarse:text-label",
                  active ? "text-fg" : "text-fg-subtle group-hover/picture:text-fg-muted",
                )}
              >
                {option.label}
              </span>
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}
