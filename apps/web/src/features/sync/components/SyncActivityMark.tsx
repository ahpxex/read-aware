/**
 * The small mark of a running sync: a ring that fills when the cycle's share
 * done is known (`syncCycleFraction`), and spins when it is not.
 *
 * With motion reduced a spinning arc would freeze into what reads as "a
 * quarter done", so an unknown share shows the static sync arrows instead.
 * Decorative: the label beside it carries the meaning.
 */
import { ArrowsClockwise } from "@phosphor-icons/react";
import { ProgressRing } from "@read-aware/ui";

export function SyncActivityMark({ fraction, size = 14 }: { fraction: number | null; size?: number }) {
  if (fraction !== null) {
    return (
      <span aria-hidden="true" className="inline-flex shrink-0">
        <ProgressRing value={fraction} size={size} />
      </span>
    );
  }
  return (
    <span aria-hidden="true" className="inline-flex shrink-0">
      <ProgressRing value={null} size={size} className="motion-reduce:hidden" />
      <ArrowsClockwise size={size + 1} weight="regular" className="hidden motion-reduce:block" />
    </span>
  );
}
