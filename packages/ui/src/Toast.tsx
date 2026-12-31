import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "@phosphor-icons/react";
import { Button } from "./Button";
import { IconButton } from "./IconButton";
import { cn } from "./lib/cn";
import { NOTICES_ATTRIBUTE } from "./lib/modal-focus";

export interface ToastOptions {
  title?: string;
  /** What there is to say beyond the title, or without one. */
  description?: ReactNode;
  variant?: "default" | "destructive" | "success";
  /** Auto-dismiss delay in ms. Pass 0 to keep the toast until closed. */
  duration?: number;
  /**
   * One follow-up affordance (retry, undo, open settings…), rendered under the
   * description. Selecting it dismisses the toast. Label is localized by the
   * caller.
   */
  action?: { label: string; onClick: () => void };
  /** Host resource cleanup on timeout, dismissal or provider unmount. */
  onDismiss?: () => void;
}

interface ToastRecord extends ToastOptions {
  id: number;
}

interface ToastContextValue {
  toast: (options: ToastOptions) => { dismiss(): void };
}

const ToastContext = createContext<ToastContextValue | null>(null);

const DEFAULT_DURATION_MS = 6000;
/** What a notice is left with, at least, once the reader is off it. */
const RESUMED_MIN_MS = 1500;

/** A notice's time: running until `timer` fires, or held with `left` to go. */
type Countdown = { timer: number | null; startedAt: number; left: number };

// No tinted fills (the house style bans loud panels): a failure has a firmer
// border and its title in the danger color; what went well says so in its words
// and looks like any notice, so that it never outshines a failure.
const variantClasses = {
  default: "border-border bg-[var(--ra-main-surface-color)] text-fg-muted",
  destructive: "border-border-strong bg-[var(--ra-main-surface-color)] text-fg-muted",
  success: "border-border bg-[var(--ra-main-surface-color)] text-fg-muted",
} as const;

const titleClasses = {
  default: "text-fg",
  destructive: "text-danger",
  success: "text-fg",
} as const;

/**
 * Transient notices, stacked in the top-right corner (across the top of a
 * phone, at its margins): auto-dismissed after a
 * few seconds and always manually dismissable. For one-shot events (import
 * results, background failures) that should never park permanently in the
 * page flow — persistent state belongs to Alert.
 *
 * Their time stops while the pointer is over one or the keyboard is on one, so
 * that a notice with an action never goes as it is being reached for. Tab gets
 * to them from any modal surface (`useModalFocus`).
 */
export function ToastProvider({
  children,
  closeLabel = "Dismiss",
}: {
  children: ReactNode;
  /** Accessible label for each toast's close button (localize at the mount site). */
  closeLabel?: string;
}) {
  const [toasts, setToasts] = useState<ToastRecord[]>([]);
  const nextIdRef = useRef(1);
  const countdownsRef = useRef(new Map<number, Countdown>());
  const recordsRef = useRef(new Map<number, ToastRecord>());
  const lifetimeRef = useRef(0);
  /** What the reader has on the notices: their time stands still. */
  const heldRef = useRef({ pointer: false, focus: false });
  /** Where the keyboard was before it went to a notice. */
  const cameFromRef = useRef<HTMLElement | null>(null);
  const regionRef = useRef<HTMLDivElement | null>(null);

  const resumeRef = useRef(() => {});

  const dismiss = useCallback((id: number) => {
    const record = recordsRef.current.get(id);
    if (!record) return;
    recordsRef.current.delete(id);
    setToasts((current) => current.filter((toast) => toast.id !== id));
    const timer = countdownsRef.current.get(id)?.timer;
    if (timer != null) window.clearTimeout(timer);
    countdownsRef.current.delete(id);
    // The button that was pressed goes with its notice, and tells nobody that
    // it lost the pointer or the focus.
    const region = regionRef.current;
    const notice = region?.querySelector(`[data-notice="${id}"]`);
    if (notice?.contains(document.activeElement)) {
      if (cameFromRef.current?.isConnected) cameFromRef.current.focus({ preventScroll: true });
      cameFromRef.current = null;
      heldRef.current.focus = false;
    }
    heldRef.current.pointer = false;
    resumeRef.current();
    try {
      record.onDismiss?.();
    } catch (error) {
      console.error("Toast cleanup failed", error);
    }
  }, []);

  const run = useCallback(
    (id: number, countdown: Countdown) => {
      countdown.startedAt = Date.now();
      countdown.timer = window.setTimeout(() => dismiss(id), countdown.left);
    },
    [dismiss],
  );
  const resume = useCallback(() => {
    if (heldRef.current.pointer || heldRef.current.focus) return;
    for (const [id, countdown] of countdownsRef.current) if (countdown.timer === null) run(id, countdown);
  }, [run]);
  resumeRef.current = resume;
  const hold = useCallback((by: "pointer" | "focus") => {
    heldRef.current[by] = true;
    for (const countdown of countdownsRef.current.values()) {
      if (countdown.timer === null) continue;
      window.clearTimeout(countdown.timer);
      countdown.timer = null;
      countdown.left = Math.max(RESUMED_MIN_MS, countdown.left - (Date.now() - countdown.startedAt));
    }
  }, []);
  const release = useCallback(
    (by: "pointer" | "focus") => {
      heldRef.current[by] = false;
      resume();
    },
    [resume],
  );

  const toast = useCallback(
    (options: ToastOptions) => {
      const id = nextIdRef.current++;
      recordsRef.current.set(id, { ...options, id });
      setToasts((current) => [...current, { ...options, id }]);
      const duration = options.duration ?? DEFAULT_DURATION_MS;
      if (duration > 0) {
        countdownsRef.current.set(id, { timer: null, startedAt: 0, left: duration });
        resume();
      }
      return { dismiss: () => dismiss(id) };
    },
    [dismiss, resume],
  );

  useEffect(() => {
    const epoch = ++lifetimeRef.current;
    // The maps live as long as the provider; only their contents change.
    const countdowns = countdownsRef.current,
      pending = recordsRef.current;
    return () => {
      // StrictMode's setup/cleanup replay is not a real provider teardown.
      queueMicrotask(() => {
        // oxlint-disable-next-line react-hooks/exhaustive-deps -- reads the latest epoch on purpose: a replayed setup has advanced it
        if (lifetimeRef.current !== epoch) return;
        for (const { timer } of countdowns.values()) if (timer !== null) window.clearTimeout(timer);
        countdowns.clear();
        const records = [...pending.values()];
        pending.clear();
        for (const record of records) {
          try {
            record.onDismiss?.();
          } catch (error) {
            console.error("Toast cleanup failed", error);
          }
        }
      });
    };
  }, []);

  const value = useMemo(() => ({ toast }), [toast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      {createPortal(
        <div
          ref={regionRef}
          {...{ [NOTICES_ATTRIBUTE]: "" }}
          aria-live="polite"
          onPointerOver={() => hold("pointer")}
          onPointerLeave={() => release("pointer")}
          onFocus={(event) => {
            const from = event.relatedTarget;
            if (from instanceof HTMLElement && !event.currentTarget.contains(from)) cameFromRef.current = from;
            hold("focus");
          }}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) release("focus");
          }}
          className="pointer-events-none fixed right-[calc(1rem+var(--ra-safe-right,0px))] top-[calc(1rem+var(--ra-safe-top,0px))] z-[80] flex flex-col gap-2 max-sm:left-[calc(1rem+var(--ra-safe-left,0px))] sm:w-80"
        >
          {toasts.map((entry) => (
            <div
              key={entry.id}
              role="status"
              data-notice={entry.id}
              className={cn(
                "ra-motion-overlay-pop pointer-events-auto flex items-start gap-2 rounded-surface border px-4 py-3 text-sm shadow-sm",
                variantClasses[entry.variant ?? "default"],
              )}
            >
              <div className="min-w-0 flex-1">
                {entry.title && (
                  <p className={cn("font-medium", titleClasses[entry.variant ?? "default"])}>{entry.title}</p>
                )}
                {entry.description != null && (
                  <div
                    className={cn(
                      "max-h-60 overflow-y-auto whitespace-pre-wrap break-words",
                      entry.title !== undefined && "mt-1",
                    )}
                  >
                    {entry.description}
                  </div>
                )}
                {entry.action && (
                  <Button
                    size="sm"
                    variant="link"
                    className="mt-1 h-auto p-0 text-caption underline underline-offset-2"
                    onClick={() => {
                      try {
                        entry.action?.onClick();
                      } finally {
                        dismiss(entry.id);
                      }
                    }}
                  >
                    {entry.action.label}
                  </Button>
                )}
              </div>
              <IconButton
                size="sm"
                className="-mr-2 -mt-1.5 shrink-0"
                icon={<X size={14} aria-hidden="true" />}
                label={closeLabel}
                onClick={() => dismiss(entry.id)}
              />
            </div>
          ))}
        </div>,
        document.body,
      )}
    </ToastContext.Provider>
  );
}

/** Fire transient notices. Must be called under a ToastProvider. */
export function useToast(): ToastContextValue {
  const context = useContext(ToastContext);
  if (!context) {
    throw new Error("useToast must be used within a ToastProvider");
  }
  return context;
}
