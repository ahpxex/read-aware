import { useRef, useEffect, useLayoutEffect, useId, useCallback, useState } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { CaretDown } from "@phosphor-icons/react";
import { cn } from "./lib/cn";
import { useEscapeLayer } from "./lib/escape-layers";
import { safeViewport } from "./lib/safe-viewport";
import { resolveVerticalPlacement } from "./lib/useVerticalPlacement";
import { ScrollArea } from "./ScrollArea";

/** Room between the trigger and the listbox. */
const MENU_GAP = 6;
/** The listbox's full height; it flips above only when this does not fit below. */
const MENU_CAP = 240;
/** A title stands at the top of its page and its list may take most of the room below. */
const TITLE_MENU_CAP = 400;
/** A title's listbox is as wide as its options, between this and the room beside it. */
const TITLE_MENU_MIN_WIDTH = 208;
/** The listbox never shrinks below this, even with less room on both sides. */
const MENU_MIN_HEIGHT = 96;

/** Viewport-fixed coordinates for the portaled listbox. */
type MenuPosition = {
  /** Preserve scoped typography when rendering under document.body. */
  fontFamily: string;
  left: number;
  width: number;
  /** From the trigger's left edge to the end of the window. */
  room: number;
  maxHeight: number;
  placeBelow: boolean;
  /**
   * Distance from the viewport edge the menu grows away from: `top` when
   * placed below the trigger, `bottom` when placed above. Anchoring the
   * near edge keeps the menu hugging the trigger whatever its content height.
   */
  offset: number;
};

type SelectOption = {
  label: string;
  value: string;
  /** Right-aligned content inside the option — badges, hints, inline actions. */
  accessory?: ReactNode;
  /** Neighbouring options of the same group are listed under its name. */
  group?: string;
};

type OptionRun = { group?: string; options: { option: SelectOption; index: number }[] };

/** The options in order, parted where the group changes. */
function groupRuns(options: SelectOption[]): OptionRun[] {
  const runs: OptionRun[] = [];
  options.forEach((option, index) => {
    const last = runs[runs.length - 1];
    if (last && last.group === option.group) last.options.push({ option, index });
    else runs.push({ group: option.group, options: [{ option, index }] });
  });
  return runs;
}

type SelectProps = {
  /**
   * Visible label. Omit ONLY inside a composite control that labels the group
   * itself (see TimeField) — then pass `ariaLabel` so the combobox still has
   * an accessible name.
   */
  label?: string;
  /** Accessible name when there is no visible label. */
  ariaLabel?: string;
  options: SelectOption[];
  value?: string;
  defaultValue?: string;
  onChange?: (value: string) => void;
  helperText?: string;
  error?: string;
  placeholder?: string;
  /** "title" is a page's title that says which of the options the page shows: display type, as wide as its text. */
  variant?: "underline" | "outlined" | "title";
  disabled?: boolean;
  name?: string;
  className?: string;
  /**
   * Content pinned above the option list — an action row such as
   * "Import font…". Rendered as a function so the row can close the popup
   * after firing its own action.
   */
  popupHeader?: (close: () => void) => ReactNode;
};

export function Select({
  label,
  ariaLabel,
  options,
  value: controlledValue,
  defaultValue,
  onChange,
  helperText,
  error,
  placeholder,
  variant = "underline",
  disabled,
  name,
  className,
  popupHeader,
}: SelectProps) {
  const id = useId();
  const hasError = !!error;
  const [open, setOpen] = useState(false);
  const [internalValue, setInternalValue] = useState(defaultValue ?? "");
  const containerRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const listboxRef = useRef<HTMLUListElement>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [position, setPosition] = useState<MenuPosition | null>(null);

  const currentValue = controlledValue !== undefined ? controlledValue : internalValue;
  const selectedOption = options.find((o) => o.value === currentValue);
  const displayText = selectedOption?.label ?? placeholder ?? "";
  const isPlaceholder = !selectedOption;

  const select = useCallback(
    (val: string) => {
      if (controlledValue === undefined) setInternalValue(val);
      onChange?.(val);
      setOpen(false);
    },
    [controlledValue, onChange, setInternalValue, setOpen],
  );

  // close on outside click (Escape: the layer below) — the listbox is portaled to <body>, so it
  // is outside `containerRef`; treat `popupRef` as "inside" too or an option
  // click would dismiss before it registers.
  useEffect(() => {
    if (!open) return;
    function onMouseDown(e: MouseEvent) {
      const target = e.target as Node;
      if (containerRef.current?.contains(target)) return;
      if (popupRef.current?.contains(target)) return;
      setOpen(false);
    }
    document.addEventListener("mousedown", onMouseDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
    };
  }, [open, setOpen]);
  useEscapeLayer(open, () => setOpen(false));

  // Anchor the portaled listbox to the trigger with fixed coordinates, so it
  // floats above any scroll container (e.g. a settings dialog) instead of
  // extending its scroll area and shoving the layout. Flips above the trigger
  // when there is more room there. Recomputed on scroll/resize while open;
  // useLayoutEffect positions it before paint to avoid a flash.
  const updatePosition = useCallback(() => {
    const button = buttonRef.current;
    if (!button) return;
    const rect = button.getBoundingClientRect();
    const viewport = safeViewport();
    // Prefer below; flip above only when a full-height menu can't fit below
    // AND above actually offers more room.
    const cap = variant === "title" ? TITLE_MENU_CAP : MENU_CAP;
    const { side, space } = resolveVerticalPlacement({
      anchor: rect,
      viewport,
      margin: MENU_GAP,
      desired: cap,
      side: "auto",
    });
    const placeBelow = side === "bottom";
    const maxHeight = Math.max(MENU_MIN_HEIGHT, Math.min(cap, space));
    // The near edge hugs the trigger whatever the list's height.
    const offset = placeBelow ? rect.bottom + MENU_GAP : window.innerHeight - rect.top + MENU_GAP;
    setPosition({
      left: rect.left,
      width: rect.width,
      room: viewport.right - MENU_GAP - rect.left,
      maxHeight,
      placeBelow,
      offset,
      fontFamily: getComputedStyle(button).fontFamily,
    });
  }, [setPosition, variant]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    const reposition = () => updatePosition();
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [open, updatePosition]);

  // scroll active option into view
  useEffect(() => {
    if (!open || activeIndex < 0) return;
    const items = listboxRef.current?.querySelectorAll<HTMLElement>('[role="option"]');
    items?.[activeIndex]?.scrollIntoView({ block: "nearest" });
  }, [open, activeIndex]);

  function handleKeyDown(e: React.KeyboardEvent) {
    if (disabled) return;
    switch (e.key) {
      case "Enter":
      case " ":
        e.preventDefault();
        if (open && activeIndex >= 0) {
          select(options[activeIndex].value);
        } else {
          setOpen(true);
          setActiveIndex(options.findIndex((o) => o.value === currentValue));
        }
        break;
      case "ArrowDown":
        e.preventDefault();
        if (!open) {
          setOpen(true);
          setActiveIndex(options.findIndex((o) => o.value === currentValue));
        } else {
          setActiveIndex((i) => Math.min(i + 1, options.length - 1));
        }
        break;
      case "ArrowUp":
        e.preventDefault();
        if (open) {
          setActiveIndex((i) => Math.max(i - 1, 0));
        }
        break;
    }
  }

  const optionRow = ({ option, index }: OptionRun["options"][number]) => (
    <li
      key={option.value}
      id={`${id}-option-${index}`}
      role="option"
      aria-selected={option.value === currentValue}
      onMouseEnter={() => setActiveIndex(index)}
      onClick={() => select(option.value)}
      className={cn(
        "flex cursor-pointer items-center justify-between gap-2 rounded-control px-2.5 py-1.5 text-sm transition-colors pointer-coarse:py-3",
        index === activeIndex && "bg-fill",
        option.value === currentValue ? "font-medium text-fg" : "text-fg-muted",
      )}
    >
      <span className="truncate">{option.label}</span>
      {option.accessory}
    </li>
  );

  const activeDescendant = open && activeIndex >= 0 ? `${id}-option-${activeIndex}` : undefined;

  return (
    <div ref={containerRef} className={cn("flex flex-col gap-1.5", className)}>
      {label !== undefined && (
        <label
          id={`${id}-label`}
          className={cn("font-sans text-[13px] font-medium", hasError ? "text-danger" : "text-fg-muted")}
        >
          {label}
        </label>
      )}

      {/* hidden native input for form submission */}
      {name && <input type="hidden" name={name} value={currentValue} />}

      <div className="relative">
        <button
          ref={buttonRef}
          type="button"
          role="combobox"
          id={id}
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={`${id}-listbox`}
          aria-labelledby={label !== undefined ? `${id}-label` : undefined}
          aria-label={label === undefined ? ariaLabel : undefined}
          aria-activedescendant={activeDescendant}
          aria-invalid={hasError || undefined}
          aria-describedby={hasError ? `${id}-error` : helperText ? `${id}-helper` : undefined}
          disabled={disabled}
          onClick={() => {
            if (disabled) return;
            if (!open) setActiveIndex(options.findIndex((option) => option.value === currentValue));
            setOpen((value) => !value);
          }}
          onKeyDown={handleKeyDown}
          className={cn(
            "flex touch-target items-center bg-transparent text-left outline-none",
            variant === "title"
              ? "h-9 max-w-full rounded-control font-serif text-xl focus-visible:ring-1 focus-visible:ring-fg"
              : "w-full justify-between font-sans text-base",
            isPlaceholder ? "text-fg-subtle" : "text-fg",
            disabled && "cursor-not-allowed opacity-50",
            variant === "underline" &&
              cn("border-b pb-2", hasError ? "border-danger/60 focus:border-danger" : "border-border focus:border-fg"),
            variant === "outlined" &&
              cn(
                "rounded-control border px-3 py-2",
                hasError ? "border-danger/60 focus:border-danger" : "border-border focus:border-fg",
              ),
          )}
        >
          <span className="truncate">{displayText}</span>
          <CaretDown
            size={variant === "title" ? 14 : 16}
            weight="bold"
            className={cn("ml-2 shrink-0 text-fg-subtle transition-transform", open && "rotate-180")}
          />
        </button>

        {open &&
          position &&
          typeof document !== "undefined" &&
          createPortal(
            <div
              ref={popupRef}
              // Marks body-portaled floating UI: ancestor popovers/menus must
              // not treat clicks in here as "outside" (see Popover/DropdownMenu).
              data-ui-portal=""
              style={{
                position: "fixed",
                // A title's display type is the title's own.
                fontFamily: variant === "title" ? undefined : position.fontFamily,
                ...(position.placeBelow ? { top: position.offset } : { bottom: position.offset }),
                left: position.left,
                ...(variant === "title"
                  ? { minWidth: Math.max(position.width, TITLE_MENU_MIN_WIDTH), maxWidth: position.room }
                  : { width: position.width }),
                // The whole surface, its frame and header included, has to fit the room.
                maxHeight: position.maxHeight,
                zIndex: 80,
              }}
              className={cn(
                "ra-motion-overlay-pop flex flex-col",
                position.placeBelow ? "origin-top" : "origin-bottom",
              )}
            >
              <div className="flex min-h-0 w-full flex-col rounded-surface border border-border bg-[var(--ra-main-surface-color)] p-1">
                {popupHeader?.(() => setOpen(false))}
                <ScrollArea className="min-h-0 w-full">
                  <ul
                    ref={listboxRef}
                    id={`${id}-listbox`}
                    role="listbox"
                    aria-labelledby={label !== undefined ? `${id}-label` : undefined}
                    aria-label={label === undefined ? ariaLabel : undefined}
                  >
                    {groupRuns(options).map((run) => {
                      const first = run.options[0].index;
                      if (run.group === undefined) return run.options.map(optionRow);
                      return (
                        <li key={`group-${first}`} role="presentation">
                          <ul role="group" aria-labelledby={`${id}-group-${first}`}>
                            <li
                              id={`${id}-group-${first}`}
                              role="presentation"
                              className={cn(
                                "px-2.5 pb-1 font-sans text-eyebrow font-medium text-fg-subtle",
                                first === 0 ? "pt-1" : "mt-1 border-t border-border pt-3",
                              )}
                            >
                              {run.group}
                            </li>
                            {run.options.map(optionRow)}
                          </ul>
                        </li>
                      );
                    })}
                  </ul>
                </ScrollArea>
              </div>
            </div>,
            document.body,
          )}
      </div>

      {hasError && (
        <p id={`${id}-error`} className="text-[11px] leading-tight text-danger">
          {error}
        </p>
      )}
      {!hasError && helperText && (
        <p id={`${id}-helper`} className="text-[11px] leading-tight text-fg-muted">
          {helperText}
        </p>
      )}
    </div>
  );
}
