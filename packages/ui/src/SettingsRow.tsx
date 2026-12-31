import { CaretRight } from "@phosphor-icons/react";
import { useId, type ButtonHTMLAttributes, type ReactNode } from "react";
import { InfoTip } from "./InfoTip";
import { cn } from "./lib/cn";

type SettingsRowProps = {
  title: ReactNode;
  /**
   * What the reader must know before touching the control: a consequence, where data goes, the state it is in, why it
   * is off. Never the title in other words.
   */
  description?: ReactNode;
  /** What the thing is or how it goes about it, for a reader who asks: it stands behind a mark after the title. */
  hint?: string;
  /**
   * What stands on the trailing edge: a toggle, a select, a button. On a row
   * that `opens` a page it is the setting's value in words, not a control.
   */
  control?: ReactNode;
  /** Where the control stands once a narrow row has dropped it to its own line:
   * at the trailing edge, or under the title when it reads as a line of words. */
  droppedControl?: "end" | "start";
  /** The row leads to a page of its own: all of it is one button, named by the title, with a chevron at its end. */
  opens?: ButtonHTMLAttributes<HTMLButtonElement> & { [data: `data-${string}`]: string };
  /** On a row that `opens` a page: a control of its own over the row's button, a switch, in the chevron's place. */
  action?: ReactNode;
  /**
   * Block content under the label and control, across the row's full width
   * (a usage meter, a short list). The description is a paragraph, so a
   * block belongs here instead.
   */
  detail?: ReactNode;
  className?: string;
};

/**
 * One setting: its name, a note where it needs one, and its control at the
 * other end. Rows stand under each other on a `Plate`, told apart by the room
 * each one has: no line runs between them.
 */
export function SettingsRow({
  title,
  description,
  hint,
  control,
  droppedControl = "end",
  opens,
  action,
  detail,
  className,
}: SettingsRowProps) {
  const id = useId();
  const titleId = `${id}-title`;
  const { className: opensClassName, ...opensProps } = opens ?? {};
  return (
    <div
      className={cn(
        // flex-wrap + a minimum basis on the text column: when the row is too
        // narrow for label + control side by side (settings on a phone), the
        // control drops to its own line instead of overflowing.
        "flex min-h-10 flex-wrap items-center justify-between gap-x-5 gap-y-1.5 pointer-coarse:min-h-12",
        // On a touch screen a control dropped to the row's foot, a line of words high, keeps a fingertip's
        // reach (22px from its middle) to itself: the next row's button would lie over what goes beyond.
        "pointer-coarse:py-2.5",
        description || detail ? "py-2.25" : "py-1",
        opens && "group/opens relative",
        className,
      )}
    >
      {/* A description needs a line's width before it is worth sharing one; a lone
          title takes little, but never less than its longest word, or its whole line
          where the control reads well under it, as a page's summary does. */}
      <div
        className={cn(
          "flex-1",
          description
            ? "min-w-0 basis-52"
            : cn("min-w-min", droppedControl === "start" || opens ? "basis-auto" : "basis-24"),
        )}
      >
        <p className="font-sans text-label text-fg pointer-coarse:text-sm">
          {opens ? (
            <button
              type="button"
              {...opensProps}
              id={titleId}
              aria-describedby={control ? `${id}-value` : undefined}
              className={cn(
                "text-left outline-none after:absolute after:inset-y-0 after:-inset-x-2 after:rounded-control focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-fg",
                opensClassName,
              )}
            >
              {title}
            </button>
          ) : (
            <span id={hint ? titleId : undefined}>{title}</span>
          )}
          {hint && (
            // Over the button the row may be.
            <InfoTip labelledBy={titleId} className={cn("ml-1", opens && "relative z-[1]")}>
              {hint}
            </InfoTip>
          )}
        </p>
        {description && (
          <p className="font-sans text-caption text-fg-subtle pointer-coarse:text-label">{description}</p>
        )}
      </div>
      {opens ? (
        <span className="ml-auto flex min-w-0 max-w-full items-center gap-1.5 font-sans text-label text-fg-muted transition-colors group-hover/opens:text-fg pointer-coarse:text-sm">
          {control && (
            <span id={`${id}-value`} className="min-w-0 truncate">
              {control}
            </span>
          )}
          {action ? (
            <span className="relative z-[1] flex items-center">{action}</span>
          ) : (
            <CaretRight size={12} aria-hidden="true" className="-mr-0.75 shrink-0 text-fg-subtle" />
          )}
        </span>
      ) : (
        control && (
          <div className={cn("flex max-w-full items-center", droppedControl === "end" && "ml-auto")}>{control}</div>
        )
      )}
      {detail && <div className="w-full min-w-0 basis-full">{detail}</div>}
    </div>
  );
}
