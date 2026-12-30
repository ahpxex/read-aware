import { useId } from "react";
import { cn } from "./lib/cn";

type ToggleProps = {
  /** Visible label rendered next to the switch. Omit for a label-less switch. */
  label?: string;
  /** Accessible name used when no visible `label` is rendered. */
  "aria-label"?: string;
  checked: boolean;
  disabled?: boolean;
  "aria-busy"?: boolean;
  onChange: (checked: boolean) => void;
  className?: string;
  error?: string;
};

export function Toggle({
  label,
  checked,
  disabled = false,
  "aria-busy": ariaBusy,
  onChange,
  className,
  error,
  "aria-label": ariaLabel,
}: ToggleProps) {
  const id = useId();
  const labelId = `${id}-label`;
  const hasLabel = Boolean(label);

  return (
    <div className={cn("flex flex-wrap items-center gap-3", className)}>
      <button
        type="button"
        role="switch"
        disabled={disabled}
        aria-busy={ariaBusy}
        aria-checked={checked}
        aria-labelledby={hasLabel ? labelId : undefined}
        aria-label={hasLabel ? undefined : ariaLabel}
        aria-invalid={error ? true : undefined}
        aria-describedby={error ? `${id}-error` : undefined}
        onClick={() => onChange(!checked)}
        className={cn(
          // A switch stands at the end of its row, often at the edge of what
          // scrolls: `contain-layout` keeps its reach out of the scroll width
          // (it has no text whose baseline that would cost).
          "contain-layout",
          // The track's color and the knob's slide share one duration and the
          // design system's ease-out, so the switch settles rather than snaps.
          "relative inline-flex h-4.5 w-8 touch-target shrink-0 items-center rounded-full border transition-colors duration-200 ease-[var(--ra-ease-out-quart)] motion-reduce:transition-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg disabled:cursor-not-allowed disabled:opacity-50",
          // Off is an empty track, on a filled one: the two are told apart by more than a shade of gray.
          checked ? "border-fg bg-fg" : "border-control bg-transparent",
        )}
      >
        <span
          className={cn(
            "inline-block h-2.5 w-2.5 rounded-full transition-[translate,background-color] duration-200 ease-[var(--ra-ease-out-quart)] motion-reduce:transition-none",
            checked ? "translate-x-[17px] bg-inverse-fg" : "translate-x-[3px] bg-control",
          )}
        />
      </button>
      {hasLabel && (
        <span
          id={labelId}
          className="font-sans text-sm text-fg select-none cursor-pointer"
          onClick={() => {
            if (!disabled) onChange(!checked);
          }}
        >
          {label}
        </span>
      )}
      {error && (
        <p id={`${id}-error`} className="basis-full text-label text-danger">
          {error}
        </p>
      )}
    </div>
  );
}
