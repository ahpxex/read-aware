/**
 * The head of the sync page: where sync stands in one sentence, what that means
 * for the reader, and the one thing to press. What belongs to it follows as
 * children.
 */
import type { ReactNode } from "react";
import { cn } from "@read-aware/ui/cn";
import { useTranslation } from "@/i18n";

type SyncSentenceProps = {
  /** Undefined for the moment before anything is known. */
  says: string | undefined;
  means?: string | null;
  control?: ReactNode;
  children?: ReactNode;
};

export function SyncSentence({ says, means, control, children }: SyncSentenceProps) {
  const { t } = useTranslation("settings");
  return (
    <section aria-label={t("dataSync.sync")} className="min-w-0">
      {/* Holds the sentence's place until the store has answered, so the page does not jump. */}
      <div
        className={cn("flex flex-wrap items-start justify-between gap-x-6 gap-y-3", says === undefined && "min-h-13")}
      >
        <div className="min-w-0 flex-1 basis-60">
          <h2 aria-live="polite" className="font-serif text-lg text-balance text-fg tabular-nums">
            {says}
          </h2>
          {means && <p className="mt-1 font-sans text-label text-fg-muted tabular-nums">{means}</p>}
        </div>
        {control}
      </div>
      {children}
    </section>
  );
}
