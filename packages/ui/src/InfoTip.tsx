import { useId, useState } from "react";
import {
  autoUpdate,
  flip,
  FloatingPortal,
  offset,
  safePolygon,
  shift,
  useClick,
  useDismiss,
  useFloating,
  useFocus,
  useHover,
  useInteractions,
} from "@floating-ui/react";
import { Info } from "@phosphor-icons/react";
import { useTranslation } from "react-i18next";
import { cn } from "./lib/cn";
import { useEscapeLayer } from "./lib/escape-layers";
import { safeAreaInsets } from "./lib/safe-viewport";

type InfoTipProps = {
  /** The explanation: a sentence or two of plain text, which a tip can hold and a screen reader can read out. */
  children: string;
  /** The id of the title it stands beside, which completes the button's name ("About: Reading place"). */
  labelledBy: string;
  className?: string;
};

/** As long as the pointer rests on the mark before its text shows, so that passing over it shows nothing. */
const HOVER_DELAY_MS = 200;

/** 8px of air to the window's edges, past any safe area. */
function windowPadding() {
  const { top, right, bottom, left } = safeAreaInsets();
  return { padding: { top: top + 8, right: right + 8, bottom: bottom + 8, left: left + 8 } };
}

/**
 * A small mark after a title that holds what the title does not say, for a
 * reader who wants it: what a feature is, how it goes about it. It opens under
 * the pointer, on keyboard focus, and at a tap, and lies over the page, so it
 * moves nothing. What a reader must know before touching the control (what is
 * deleted, where a key goes, what state a thing is in) stays on the page, as a
 * `SettingsRow` description.
 *
 * `Tooltip` names a control in one line and never opens at a tap; this is for
 * sentences, on a phone too.
 */
export function InfoTip({ children, labelledBy, className }: InfoTipProps) {
  const { t } = useTranslation("ui");
  const id = useId();
  const [open, setOpen] = useState(false);
  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: setOpen,
    placement: "top",
    strategy: "fixed",
    whileElementsMounted: autoUpdate,
    middleware: [offset(6), flip(windowPadding), shift(windowPadding)],
  });
  const { getReferenceProps, getFloatingProps } = useInteractions([
    // The text can be reached and selected, so it stays while the pointer moves onto it.
    // Put away by a press, it stays away until the pointer comes to the mark anew.
    useHover(context, {
      mouseOnly: true,
      move: false,
      delay: { open: HOVER_DELAY_MS },
      handleClose: safePolygon(),
    }),
    useFocus(context),
    useClick(context),
    // It hangs on its mark: once that scrolls, the text goes. Escape is the shared stack's (below).
    useDismiss(context, { escapeKey: false, ancestorScroll: true }),
  ]);
  useEscapeLayer(open, () => setOpen(false));

  return (
    <>
      <button
        ref={refs.setReference}
        type="button"
        id={`${id}-mark`}
        aria-label={t("info")}
        aria-labelledby={`${id}-mark ${labelledBy}`}
        aria-describedby={`${id}-text`}
        className={cn(
          "inline-flex h-5 w-5 touch-target shrink-0 items-center justify-center rounded-mark align-top text-fg-subtle transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fg",
          open && "text-fg",
          className,
        )}
        {...getReferenceProps()}
      >
        <Info size={14} aria-hidden="true" />
      </button>
      {/* What the mark is described by, there while the tip is closed too. */}
      <span id={`${id}-text`} hidden>
        {children}
      </span>
      {open && (
        <FloatingPortal>
          <div
            ref={refs.setFloating}
            role="tooltip"
            data-ui-portal=""
            style={{ ...floatingStyles, zIndex: 80 }}
            className="w-max max-w-[min(18rem,calc(100vw-1rem))] rounded-surface border border-border-strong bg-[var(--ra-main-surface-color)] px-3 py-2 font-sans text-label text-fg-muted"
            {...getFloatingProps()}
          >
            {children}
          </div>
        </FloatingPortal>
      )}
    </>
  );
}
