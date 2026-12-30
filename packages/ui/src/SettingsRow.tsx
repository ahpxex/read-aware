import { useId, type ReactNode } from "react";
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
  /** The control rendered on the trailing edge (toggle, select, button). */
  control?: ReactNode;
  /** Where the control stands once a narrow row has dropped it to its own line:
   * at the trailing edge, or under the title when it reads as a line of words. */
  droppedControl?: "end" | "start";
  /**
   * Block content under the label and control, across the row's full width
   * (a usage meter, a short list). The description is a paragraph, so a
   * block belongs here instead.
   */
  detail?: ReactNode;
  className?: string;
};

/**
 * A label/description pair with a trailing control. Rows are told apart by the
 * white between them, which is several times what stands between a title and its
 * description. The first and the last of a list add none outside it, so a list
 * starts and ends where a field or a paragraph in its place would.
 */
export function SettingsRow({
  title,
  description,
  hint,
  control,
  droppedControl = "end",
  detail,
  className,
}: SettingsRowProps) {
  const titleId = useId();
  return (
    <div
      className={cn(
        // flex-wrap + a minimum basis on the text column: when the row is too
        // narrow for label + control side by side (settings inside a mobile
        // sheet), the control drops to its own line instead of overflowing.
        "flex flex-wrap justify-between gap-x-6 gap-y-2 py-3 first:pt-0 last:pb-0",
        // A lone title sits level with its control, however tall the control
        // (a field, a select); a title over a description leads from the top.
        description ? "items-start" : "items-center",
        className,
      )}
    >
      {/* A description needs a line's width before it is worth sharing one; a lone
          title takes little, but never less than its longest word, or its whole line
          where the control reads well under it. */}
      <div
        className={cn(
          "flex-1",
          description ? "min-w-0 basis-52" : cn("min-w-min", droppedControl === "start" ? "basis-auto" : "basis-24"),
        )}
      >
        <p className="font-sans text-sm font-medium text-fg">
          {hint ? (
            <>
              <span id={titleId}>{title}</span>
              <InfoTip labelledBy={titleId} className="ml-1">
                {hint}
              </InfoTip>
            </>
          ) : (
            title
          )}
        </p>
        {description && <p className="mt-0.5 font-sans text-label text-fg-muted">{description}</p>}
      </div>
      {control && (
        <div
          className={cn("flex max-w-full items-center", droppedControl === "end" && "ml-auto", description && "pt-0.5")}
        >
          {control}
        </div>
      )}
      {detail && <div className="w-full min-w-0 basis-full">{detail}</div>}
    </div>
  );
}
