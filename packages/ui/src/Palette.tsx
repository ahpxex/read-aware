import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type HTMLAttributes,
  type ReactNode,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { IconButton } from "./IconButton";
import { cn } from "./lib/cn";
import { useEscapeLayer } from "./lib/escape-layers";
import { SearchField } from "./SearchField";

type PaletteProps = {
  open: boolean;
  /** Escape, a press on the backdrop. */
  onClose: () => void;
  /** The search field's label and placeholder. */
  searchLabel: string;
  query: string;
  onQueryChange: (query: string) => void;
  maxQueryLength?: number;
  /** The highlighted option's index (`PaletteOption` `index`), kept in view. */
  selectedIndex: number;
  /** ↑ / ↓: the caller moves the highlight (it knows which options it may skip). */
  onMove: (direction: 1 | -1) => void;
  /** Enter: run the highlighted option. */
  onRun: () => void;
  /**
   * Shift+Delete (the browser address bar's "remove this suggestion"): remove
   * the highlighted option. Each option's `remove` is the pointer's way to
   * the same removal.
   */
  onRemove?: () => void;
  /** A run is in flight: the panel reports busy. */
  busy?: boolean;
  /** The groups and options (`PaletteGroup`, `PaletteOption`). */
  children?: ReactNode;
  /**
   * Shown in place of the list when given: loading, a failure, no matches.
   * It is not a list of options, so it never sits inside the listbox.
   */
  status?: ReactNode;
  /** A quiet line under the list: counts, key hints. */
  footer?: ReactNode;
  /**
   * The button it was opened from, to drop from as a list of its own (a
   * page's title): under that button, over a page left as it is, and dressed
   * as a Select's list. Choosing comes first there, so the search waits to be
   * tapped instead of raising a phone's keyboard over the options.
   */
  anchorRef?: RefObject<HTMLElement | null>;
};

/** Room between the anchor and the list, as under a Select. */
const ANCHOR_GAP = 6;

/**
 * A command-palette surface: a search field over a keyboard-driven list,
 * centered high on the window above a dimmed backdrop. The search has focus;
 * ↑/↓ move the highlight, Enter runs it, Escape closes. It is an ARIA
 * combobox: the search controls a listbox, and the highlight is its active
 * descendant, so focus never leaves the field. The caller owns the
 * options (`PaletteGroup`, `PaletteOption`), the highlight and what running
 * means, so one frame serves the command center and narrower pickers alike.
 * Portaled to the body, so it lays out against the viewport from anywhere.
 */
export function Palette({
  open,
  onClose,
  searchLabel,
  query,
  onQueryChange,
  maxQueryLength = 4096,
  selectedIndex,
  onMove,
  onRun,
  onRemove,
  busy = false,
  children,
  status,
  footer,
  anchorRef,
}: PaletteProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();
  const [activeOptionId, setActiveOptionId] = useState<string | undefined>(undefined);
  const keys = useRef({ onClose, onMove, onRun, onRemove });
  keys.current = { onClose, onMove, onRun, onRemove };
  const listed = status == null;
  const anchored = anchorRef !== undefined;
  const [anchor, setAnchor] = useState<{ left: number; bottom: number } | null>(null);

  // Before paint, so it never shows anywhere else first.
  useLayoutEffect(() => {
    if (!open || !anchorRef) return;
    const place = () => {
      const rect = anchorRef.current?.getBoundingClientRect();
      if (rect) setAnchor({ left: rect.left, bottom: rect.bottom });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, anchorRef]);

  useEffect(() => {
    if (!open) return;
    const id = window.setTimeout(() => (anchored ? panelRef : inputRef).current?.focus({ preventScroll: true }), 40);
    return () => window.clearTimeout(id);
  }, [open, anchored]);

  // Closed (Escape, a run, the backdrop), focus goes back where the palette
  // was opened from, so the keyboard carries on from there. Unless what ran
  // put focus somewhere on purpose, or the place it was is gone.
  useLayoutEffect(() => {
    if (!open) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    return () => {
      const focused = document.activeElement;
      const strayed = focused === null || focused === document.body || (panel?.contains(focused) ?? false);
      if (opener?.isConnected && opener !== document.body && strayed) opener.focus({ preventScroll: true });
    };
  }, [open]);

  // Modal: focus that lands outside the palette (a window regaining focus
  // restores the page's last field, a click behind the backdrop) comes back
  // to it, so typing never reaches the page underneath.
  useEffect(() => {
    if (!open) return;
    function onFocusIn(event: FocusEvent) {
      const target = event.target;
      if (target instanceof Node && panelRef.current?.contains(target)) return;
      (anchored ? panelRef : inputRef).current?.focus();
    }
    document.addEventListener("focusin", onFocusIn);
    return () => document.removeEventListener("focusin", onFocusIn);
  }, [open, anchored]);

  useEscapeLayer(open, () => keys.current.onClose());

  // On the document, so the palette handles its keys before any page-level
  // window listener sees them.
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.defaultPrevented) return;
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        keys.current.onMove(event.key === "ArrowDown" ? 1 : -1);
      } else if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        keys.current.onRun();
      } else if (event.key === "Delete" && event.shiftKey && keys.current.onRemove) {
        event.preventDefault();
        keys.current.onRemove();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  // The highlighted option is the field's active descendant, and is kept in
  // view. Read from the list once it is drawn: an index with no option (an
  // empty or still-loading list) names nothing.
  useLayoutEffect(() => {
    if (!open || !listed) {
      setActiveOptionId(undefined);
      return;
    }
    const option = listRef.current?.querySelector<HTMLElement>(`[data-palette-index="${selectedIndex}"]`);
    setActiveOptionId(option?.id || undefined);
    option?.scrollIntoView({ block: "nearest" });
  }, [open, listed, selectedIndex, children]);

  const context = useMemo(() => ({ listboxId, anchored }), [listboxId, anchored]);

  if (!open) return null;

  return createPortal(
    <div
      data-ui-portal=""
      className={cn(
        "fixed inset-0 z-50 flex items-start",
        anchored
          ? "pb-[calc(1rem+var(--ra-safe-bottom,0px))]"
          : "ra-scrim justify-center bg-stone-950/35 pt-[max(15vh,calc(1rem+var(--ra-safe-top,0px)))] pr-[calc(1rem+var(--ra-safe-right,0px))] pb-[max(15vh,calc(1rem+var(--ra-safe-bottom,0px)))] pl-[calc(1rem+var(--ra-safe-left,0px))] backdrop-blur-sm",
      )}
      // As far from the window's end as from its start: titles are long.
      style={
        anchor && anchored
          ? { paddingTop: anchor.bottom + ANCHOR_GAP, paddingLeft: anchor.left, paddingRight: anchor.left }
          : undefined
      }
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={searchLabel}
        aria-busy={busy}
        tabIndex={anchored ? -1 : undefined}
        className={cn(
          "flex max-h-full w-full flex-col overflow-hidden rounded-surface border border-border bg-[var(--ra-main-surface-color)]",
          anchored
            ? "ra-motion-overlay-pop max-w-md origin-top outline-none"
            : "max-w-xl shadow-[0_12px_32px_rgba(28,25,23,0.15)] animate-in fade-in slide-in-from-top-2 duration-200",
        )}
        onClick={(event) => event.stopPropagation()}
      >
        <div
          className={cn("flex shrink-0 items-center gap-3 border-b border-border py-3", anchored ? "px-3.5" : "px-4")}
        >
          <SearchField
            ref={inputRef}
            variant="plain"
            label={searchLabel}
            role="combobox"
            aria-expanded={listed}
            aria-controls={listed ? listboxId : undefined}
            aria-activedescendant={activeOptionId}
            aria-autocomplete="list"
            aria-keyshortcuts={onRemove ? "Shift+Delete" : undefined}
            value={query}
            maxLength={maxQueryLength}
            onChange={(event) => onQueryChange(event.target.value)}
            placeholder={searchLabel}
            className="w-full"
          />
        </div>
        {listed ? (
          <div
            ref={listRef}
            id={listboxId}
            role="listbox"
            aria-label={searchLabel}
            className={cn("ra-scrollarea max-h-[55vh] min-h-0 overflow-y-auto", anchored ? "p-1" : "py-2")}
          >
            <PaletteContext.Provider value={context}>{children}</PaletteContext.Provider>
          </div>
        ) : (
          <div className="ra-scrollarea max-h-[55vh] min-h-0 overflow-y-auto py-2">{status}</div>
        )}
        {footer && (
          <div className="flex shrink-0 items-center justify-between border-t border-border px-4 py-2 text-xs text-fg-subtle">
            {footer}
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}

/**
 * The listbox's id, which options derive theirs from, so the search can name
 * the highlighted one; and whether the list is dressed as a Select's.
 */
const PaletteContext = createContext<{ listboxId: string; anchored: boolean } | null>(null);

/** A labelled run of options. */
export function PaletteGroup({ label, children }: { label: string; children: ReactNode }) {
  const labelId = useId();
  const anchored = useContext(PaletteContext)?.anchored ?? false;
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className={anchored ? "not-first:mt-1 not-first:border-t not-first:border-border not-first:pt-2" : "mb-1"}
    >
      <div
        id={labelId}
        className={
          anchored
            ? "px-2.5 pt-1 pb-1 text-eyebrow font-medium text-fg-subtle"
            : "px-4 pt-2 pb-1 text-xs lowercase text-fg-subtle"
        }
      >
        {label}
      </div>
      {children}
    </div>
  );
}

type PaletteOptionProps = Omit<HTMLAttributes<HTMLDivElement>, "onClick" | "children" | "role" | "id"> & {
  /** Position in the caller's flat option order (the highlight's index). */
  index: number;
  selected: boolean;
  disabled?: boolean;
  onRun: () => void;
  /** The pointer moved over it: the caller highlights it. */
  onHover: () => void;
  children: ReactNode;
  /**
   * Removing this option by pointer: a control at its end, shown while it is
   * hovered or highlighted. An option holds no controls and focus stays in the
   * search, so the control is hidden from assistive technology and out of the
   * tab order; the keyboard's way is the palette's `onRemove` (Shift+Delete),
   * which the control's tooltip names. Both must remove the same way.
   */
  remove?: { label: string; icon: ReactNode; onRemove: () => void };
};

/**
 * One option: highlighted with a bar at its start, ↵ at its end when it can
 * run (the remove control takes that place when given; a touch screen has no
 * key to name). The pointer runs it with a click;
 * the keyboard with Enter in the search.
 */
export function PaletteOption({
  index,
  selected,
  onRun,
  onHover,
  children,
  remove,
  disabled = false,
  className,
  ...props
}: PaletteOptionProps) {
  const { listboxId, anchored = false } = useContext(PaletteContext) ?? {};
  return (
    <div
      className="group/palette-option relative"
      onMouseMove={() => {
        if (!disabled) onHover();
      }}
    >
      <div
        role="option"
        id={listboxId ? `${listboxId}-option-${index}` : undefined}
        data-palette-index={index}
        aria-selected={selected}
        aria-disabled={disabled || undefined}
        // The search keeps focus while the pointer picks an option.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => {
          if (!disabled) onRun();
        }}
        className={cn(
          "relative flex w-full cursor-default items-center gap-3 text-left transition-colors",
          anchored ? "rounded-control px-2.5 py-1.5 pointer-coarse:py-3" : "px-4 py-2",
          anchored ? selected && "bg-fill" : selected ? "bg-fg/[0.07]" : "hover:bg-fg/[0.04]",
          disabled && "opacity-50",
          remove && "pr-12",
          className,
        )}
        {...props}
      >
        {selected && !anchored && (
          <span className="absolute inset-y-1 left-0 w-0.5 rounded-full bg-fg" aria-hidden="true" />
        )}
        {children}
        {selected && !disabled && !remove && (
          <span className="shrink-0 text-xs text-fg-subtle pointer-coarse:hidden" aria-hidden="true">
            ↵
          </span>
        )}
      </div>
      {remove && (
        <div
          aria-hidden="true"
          className={cn(
            "absolute inset-y-0 flex items-center opacity-0 group-hover/palette-option:opacity-100 pointer-coarse:opacity-100",
            anchored ? "right-1" : "right-3",
            selected && "opacity-100",
          )}
        >
          <IconButton
            size="sm"
            label={remove.label}
            title={`${remove.label} (⇧⌦)`}
            tabIndex={-1}
            onMouseDown={(event) => event.preventDefault()}
            onClick={remove.onRemove}
            className="text-fg-subtle hover:text-danger"
            icon={remove.icon}
          />
        </div>
      )}
    </div>
  );
}
