import type { ReactNode } from "react";
import { CaretLeft, CaretRight } from "@phosphor-icons/react";
import { Heading, IconButton } from "@read-aware/ui";

type Props = {
  title: string;
  previousLabel: string;
  nextLabel: string;
  /** Absent at the first and at the latest period. */
  onPrevious?: () => void;
  onNext?: () => void;
  /** At the end of the line. */
  children?: ReactNode;
};

/** The month or the year shown, and the way to the ones beside it. */
export function PeriodHeader({ title, previousLabel, nextLabel, onPrevious, onNext, children }: Props) {
  return (
    <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <div className="flex items-center gap-1">
        <Heading size="2xl" aria-live="polite" className="mr-2 whitespace-nowrap tabular-nums">
          {title}
        </Heading>
        <IconButton
          size="sm"
          label={previousLabel}
          icon={<CaretLeft size={16} />}
          disabled={!onPrevious}
          onClick={onPrevious}
        />
        <IconButton size="sm" label={nextLabel} icon={<CaretRight size={16} />} disabled={!onNext} onClick={onNext} />
      </div>
      {children}
    </header>
  );
}
