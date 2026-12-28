import { useRef, useState, type PointerEvent } from "react";
import { cn } from "./lib/cn";
import { useNamesFit } from "./lib/use-names-fit";

type ChoiceTrackProps<T extends string> = {
  label?: string;
  value: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled: boolean;
  /** What the label's line says while no option is the value. */
  valueText?: string;
};

/** Up to this many names may take a second line; more than that need one each, or none is shown. */
const WRAPPING_NAMES = 4;
/** A press that moves this far (px) is a drag along the line. */
const DRAG_THRESHOLD = 4;

/**
 * `ChoiceGroup`'s `track` layout: a hairline across the whole row, shared out
 * evenly among the choices, the chosen one's share drawn as the tabs' bar over
 * its name. A share is pressed like any choice, or the bar is dragged along
 * the line; what is dragged to is chosen on release, so a costly change runs
 * once. Where the names of many choices have no room, the label's line names
 * the chosen one instead.
 */
export function ChoiceTrack<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  valueText,
}: ChoiceTrackProps<T>) {
  const row = useRef<HTMLDivElement>(null);
  const press = useRef<{ x: number; y: number; dragged: boolean } | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const [pointed, setPointed] = useState<number | null>(null);
  const count = options.length;
  const chosen = options.findIndex((option) => option.value === value);
  const at = dragged ?? chosen;

  const names = options.map((option) => option.label).join("\n");
  const cramped = !useNamesFit(row, names, (width) => width / count, count > WRAPPING_NAMES);

  const shareUnder = (event: PointerEvent) => {
    const { left, width } = row.current!.getBoundingClientRect();
    return Math.min(count - 1, Math.max(0, Math.floor(((event.clientX - left) / width) * count)));
  };
  const said = cramped ? (options[dragged ?? pointed ?? chosen]?.label ?? valueText) : at < 0 ? valueText : undefined;

  return (
    <>
      {(label || said) && (
        <legend className="float-left flex w-full items-baseline justify-between gap-3 font-sans text-[13px] leading-5">
          <span className="font-medium text-fg-muted">{label}</span>
          {said && (
            // The pressed button says it already.
            <span aria-hidden="true" className="truncate text-fg">
              {said}
            </span>
          )}
        </legend>
      )}
      <div
        ref={row}
        data-drag-x=""
        className="relative clear-both touch-pan-y select-none pt-1"
        onPointerDown={(event) => {
          press.current =
            !disabled && event.button === 0 ? { x: event.clientX, y: event.clientY, dragged: false } : null;
        }}
        onPointerMove={(event) => {
          if (!press.current) return;
          if (!press.current.dragged) {
            const [across, along] = [event.clientY - press.current.y, event.clientX - press.current.x].map(Math.abs);
            if (Math.max(across!, along!) < DRAG_THRESHOLD) return;
            if (across! > along!) {
              // The panel is being scrolled or pulled down, not the bar.
              press.current = null;
              return;
            }
          }
          press.current.dragged = true;
          event.currentTarget.setPointerCapture(event.pointerId);
          setDragged(shareUnder(event));
        }}
        onPointerUp={(event) => {
          if (!press.current?.dragged) return;
          const next = options[shareUnder(event)];
          setDragged(null);
          if (next && next.value !== value) onChange(next.value);
        }}
        onPointerCancel={() => {
          press.current = null;
          setDragged(null);
        }}
        onLostPointerCapture={() => setDragged(null)}
        onClickCapture={(event) => {
          // The release that ends a drag is not a press of what lies under it.
          if (press.current?.dragged) event.stopPropagation();
          press.current = null;
        }}
      >
        {/* The line and its bar lie over the buttons, whose press they let through. */}
        <span aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-3 h-px bg-border-strong" />
        {at >= 0 && (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-3 left-0 -mt-[0.5px] h-0.5 bg-fg transition-[translate] duration-250 ease-[var(--ra-ease-out-quint)] motion-reduce:transition-none"
            style={{ width: `${100 / count}%`, translate: `${at * 100}% 0` }}
          />
        )}
        <div className="flex" onPointerLeave={() => setPointed(null)}>
          {options.map((option, i) => (
            <button
              key={option.value}
              type="button"
              aria-pressed={i === chosen}
              onClick={() => onChange(option.value)}
              onPointerEnter={(event) => event.pointerType === "mouse" && setPointed(i)}
              className={cn(
                "flex min-w-0 flex-1 basis-0 cursor-pointer justify-center pt-4 font-sans text-sm leading-5 transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg",
                cramped ? "h-6 touch-target pt-0" : "pb-0.5 pointer-coarse:pb-2",
                i === at ? "text-fg" : "text-fg-subtle hover:text-fg-muted",
              )}
            >
              <span
                data-name=""
                className={cn(
                  "text-center",
                  count > WRAPPING_NAMES ? "whitespace-nowrap" : "min-w-0 px-1 text-balance",
                  cramped && "h-0 w-0 overflow-hidden opacity-0",
                )}
              >
                {option.label}
              </span>
            </button>
          ))}
        </div>
      </div>
    </>
  );
}
