import {
  useRef,
  useEffect,
  useId,
  useCallback,
  type ButtonHTMLAttributes,
  type ReactNode,
  type Ref,
  useState,
} from "react";
import { Check } from "@phosphor-icons/react";
import { cn } from "./lib/cn";
import { useEscapeLayer } from "./lib/escape-layers";
import { isPressInside } from "./lib/outside-press";
import { useHorizontalViewportCollision } from "./lib/useHorizontalViewportCollision";
import { useVerticalPlacement } from "./lib/useVerticalPlacement";
import { Tooltip } from "./Tooltip";

type DropdownItem = {
  label: string;
  onClick: () => void;
  icon?: ReactNode;
  destructive?: boolean;
  disabled?: boolean;
  checked?: boolean;
};

type DropdownMenuProps = {
  /**
   * The trigger's visuals. The menu renders the `<button>` itself (it owns
   * focus, `aria-expanded` and the keyboard), so pass non-interactive content
   * — a `<span>` styled with `buttonClassName` / `iconButtonClassName`, never a
   * `Button` or `IconButton`, which would nest a button in a button. Omit to
   * run fully controlled (e.g. a long-press-opened menu).
   */
  trigger?: ReactNode;
  /** Accessible name for an icon-only trigger. Shown as the button's native
   *  title unless `triggerTooltip` gives it a visible tooltip instead. */
  triggerLabel?: string;
  /** Visible hover/focus tooltip for the trigger, matching the icon buttons
   *  beside it (Popover's rule). Wraps only the button, so the open menu
   *  doesn't trip it, and becomes the button's description. */
  triggerTooltip?: string;
  /** Which side the trigger tooltip appears on (default "top"). */
  triggerTooltipSide?: "top" | "bottom" | "left" | "right";
  /** Classes for the trigger button itself, merged over its bare inline-flex
   *  (e.g. a full-width row, a focus ring). */
  triggerClassName?: string;
  /** The trigger button, for a caller that moves focus back to it itself
   *  (a trigger that re-renders elsewhere after one of its items runs). */
  triggerRef?: Ref<HTMLButtonElement>;
  /**
   * More for the trigger button: a drag source (an arrangeable item whose
   * button opens the item's own actions and can also be dragged) and a
   * description (`triggerTooltip`, when given, is the description instead).
   * The menu owns the button's other attributes: focus, keys, `aria-*` state.
   */
  triggerProps?: Pick<
    ButtonHTMLAttributes<HTMLButtonElement>,
    "draggable" | "onDragStart" | "onDragEnd" | "aria-describedby"
  >;
  items: DropdownItem[];
  align?: "left" | "right";
  /**
   * Side of the trigger the menu opens toward (default "auto"): "auto" prefers
   * below and flips up when the items cannot fit below and there is more room
   * above, Popover's rule. Either way the menu is capped to the measured space
   * and scrolls, so it never leaves the screen.
   */
  side?: "top" | "bottom" | "auto";
  className?: string;
  /** Controlled open state; leave undefined for internal (trigger-driven) state. */
  open?: boolean;
  /** Disables the trigger (dimmed like a disabled Button) and keeps the menu shut. */
  disabled?: boolean;
  onOpenChange?: (open: boolean) => void;
};

export function DropdownMenu({
  trigger,
  triggerLabel,
  triggerTooltip,
  triggerTooltipSide = "top",
  triggerClassName,
  triggerRef: externalTriggerRef,
  triggerProps,
  items,
  align = "left",
  side = "auto",
  className,
  open: controlledOpen,
  onOpenChange,
  disabled = false,
}: DropdownMenuProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const open = !disabled && (isControlled ? controlledOpen : uncontrolledOpen);
  const [activeIndex, setActiveIndex] = useState(-1);
  const containerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const itemRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();
  const menuId = `${id}-menu`;
  const { floatingRef, positionStyle } = useHorizontalViewportCollision(open, align);
  const menuRef = useRef<HTMLDivElement>(null);
  const placement = useVerticalPlacement(open, containerRef, menuRef, side);
  const resolvedSide = placement?.side ?? (side === "top" ? "top" : "bottom");

  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const setOpen = useCallback(
    (next: boolean) => {
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChangeRef.current?.(next);
    },
    [isControlled, setUncontrolledOpen],
  );

  const close = useCallback(() => {
    setOpen(false);
    setActiveIndex(-1);
    triggerRef.current?.focus();
  }, [setOpen, setActiveIndex]);
  // The menu's own keys close it when focus is inside; this layer covers
  // an Escape that arrives with focus elsewhere, before a dialog behind
  // the menu could take it.
  useEscapeLayer(open, close);

  useEffect(() => {
    if (!open) return;
    function handleClick(e: MouseEvent) {
      if (isPressInside(e.target, containerRef.current)) return;
      setOpen(false);
      setActiveIndex(-1);
    }
    document.addEventListener("mousedown", handleClick);
    return () => document.removeEventListener("mousedown", handleClick);
  }, [open, setOpen, setActiveIndex]);

  // Focus active item
  useEffect(() => {
    if (open && activeIndex >= 0) {
      itemRefs.current[activeIndex]?.focus();
    }
  }, [open, activeIndex]);

  function findNextEnabled(from: number, direction: 1 | -1): number {
    let idx = from;
    for (let i = 0; i < items.length; i++) {
      idx = (idx + direction + items.length) % items.length;
      if (!items[idx].disabled) return idx;
    }
    return from;
  }

  function handleTriggerKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      setOpen(true);
      setActiveIndex(findNextEnabled(-1, 1));
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setOpen(true);
      setActiveIndex(findNextEnabled(items.length, -1));
    }
  }

  function handleMenuKeyDown(e: React.KeyboardEvent) {
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setActiveIndex((i) => findNextEnabled(i, 1));
        break;
      case "ArrowUp":
        e.preventDefault();
        setActiveIndex((i) => findNextEnabled(i, -1));
        break;
      case "Home":
        e.preventDefault();
        setActiveIndex(findNextEnabled(-1, 1));
        break;
      case "End":
        e.preventDefault();
        setActiveIndex(findNextEnabled(items.length, -1));
        break;
      case "Escape":
        e.preventDefault();
        close();
        break;
      case "Tab":
        close();
        break;
    }
  }

  const setTriggerRef = useCallback(
    (element: HTMLButtonElement | null) => {
      triggerRef.current = element;
      if (typeof externalTriggerRef === "function") externalTriggerRef(element);
      else if (externalTriggerRef) externalTriggerRef.current = element;
    },
    [externalTriggerRef],
  );

  const triggerButton = (
    <button
      {...triggerProps}
      ref={setTriggerRef}
      type="button"
      aria-expanded={open}
      aria-haspopup="menu"
      aria-label={triggerLabel}
      title={triggerTooltip ? undefined : triggerLabel}
      aria-controls={open ? menuId : undefined}
      disabled={disabled}
      onClick={() => {
        if (open) {
          close();
        } else {
          setOpen(true);
          setActiveIndex(findNextEnabled(-1, 1));
        }
      }}
      onKeyDown={handleTriggerKeyDown}
      // The trigger content is a span, so it cannot see this button's
      // disabled state; the dimming Button gives a disabled button lives here.
      className={cn(
        "inline-flex min-w-0 touch-target disabled:pointer-events-none disabled:opacity-40",
        triggerClassName,
      )}
    >
      {trigger}
    </button>
  );

  return (
    <div ref={containerRef} className={cn("relative inline-flex", className)}>
      {trigger != null &&
        (triggerTooltip ? (
          <Tooltip content={triggerTooltip} side={triggerTooltipSide}>
            {triggerButton}
          </Tooltip>
        ) : (
          triggerButton
        ))}
      {open && (
        // The wrapper takes the measured space (see useVerticalPlacement); the
        // menu inside scrolls when its items need more.
        <div
          ref={floatingRef}
          style={{ ...positionStyle, maxHeight: placement ? `${placement.space}px` : undefined }}
          className={cn(
            "absolute z-50 flex w-max max-w-[calc(100vw-1rem)] flex-col",
            resolvedSide === "top" ? "bottom-full mb-1.5" : "top-full mt-1.5",
            align === "left" ? "left-0" : "right-0",
          )}
        >
          <div
            ref={menuRef}
            id={menuId}
            role="menu"
            onKeyDown={handleMenuKeyDown}
            className={cn(
              "min-h-0 min-w-[184px] max-w-full overflow-y-auto rounded-surface border border-border bg-[var(--ra-main-surface-color)] p-1",
              resolvedSide === "top" ? "ra-motion-overlay-pop-up" : "ra-motion-overlay-pop",
              resolvedSide === "top"
                ? align === "left"
                  ? "origin-bottom-left"
                  : "origin-bottom-right"
                : align === "left"
                  ? "origin-top-left"
                  : "origin-top-right",
            )}
          >
            {items.map((item, i) => (
              <button
                type="button"
                key={item.label}
                ref={(el) => {
                  itemRefs.current[i] = el;
                }}
                role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
                aria-checked={item.checked}
                tabIndex={i === activeIndex ? 0 : -1}
                disabled={item.disabled}
                onClick={() => {
                  item.onClick();
                  close();
                }}
                onMouseEnter={() => setActiveIndex(i)}
                className={cn(
                  "flex w-full items-center gap-2.5 rounded-control px-2.5 py-1.5 text-left text-sm outline-none transition-colors pointer-coarse:py-3",
                  item.destructive
                    ? cn("text-danger", i === activeIndex ? "bg-danger/10" : "hover:bg-danger/10 focus:bg-danger/10")
                    : cn("text-fg-muted", i === activeIndex ? "bg-fill text-fg" : "hover:bg-fill focus:bg-fill"),
                  item.disabled && "cursor-not-allowed opacity-50",
                )}
              >
                {item.icon && (
                  <span className="flex h-4 w-4 shrink-0 items-center justify-center text-fg-subtle">{item.icon}</span>
                )}
                <span className="min-w-0 flex-1 truncate">{item.label}</span>
                {item.checked && <Check size={16} aria-hidden="true" className="shrink-0" />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
