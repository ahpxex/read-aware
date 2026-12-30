import type { ReactNode } from "react";
import { cn } from "@read-aware/ui/cn";

type SettingsOpeningProps = {
  /** Where the thing the page is about stands, in one sentence. Undefined for the moment before it is known. */
  says: ReactNode | undefined;
  /** What that means for the reader. */
  means?: ReactNode;
  /** The one thing to press here. */
  control?: ReactNode;
  /** A picture before the sentence: the app's icon. */
  leading?: ReactNode;
  /** The section's name, for a sentence that changes while it is read. */
  label?: string;
  /** What belongs to the sentence and stands under it: a meter, a row of covers. */
  children?: ReactNode;
  /** On a plate further down a page that already has a title of its own, the sentence is a size smaller. */
  inset?: boolean;
};

/**
 * The head of a settings page that opens with how things are rather than with
 * its own name: one sentence in the display face, a line of what it means, and
 * the page's main button at its end.
 */
export function SettingsOpening({
  says,
  means,
  control,
  leading,
  label,
  children,
  inset = false,
}: SettingsOpeningProps) {
  const Heading = inset ? "h3" : "h2";
  return (
    <section aria-label={label} className="min-w-0">
      {/* Holds the sentence's place until the store has answered, so the page does not jump. */}
      <div className={cn("flex flex-wrap items-center gap-x-6 gap-y-3", says === undefined && "min-h-14")}>
        <div className="flex min-w-0 flex-1 basis-60 items-center gap-4">
          {leading}
          <div className="min-w-0">
            <Heading
              aria-live="polite"
              className={cn(
                "font-serif text-balance text-fg tabular-nums [overflow-wrap:anywhere]",
                inset ? "text-lg" : "text-2xl leading-8.5 pointer-coarse:leading-8",
              )}
            >
              {says}
            </Heading>
            {means && <p className="mt-1 text-pretty font-sans text-label text-fg-muted tabular-nums">{means}</p>}
          </div>
        </div>
        {control && <div className="flex max-w-full shrink-0 items-center gap-2">{control}</div>}
      </div>
      {children}
    </section>
  );
}
