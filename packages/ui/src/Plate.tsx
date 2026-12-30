import type { ReactNode } from "react";
import { cn } from "./lib/cn";

type PlateProps = {
  children: ReactNode;
  /** The content reaches the plate's edges: a picture, a page of a book. */
  flush?: boolean;
  className?: string;
};

/**
 * The ground a group of settings stands on: one white sheet on the paper, with
 * its rows told apart by the room each one has rather than by lines. A page is
 * a few plates, and what is not a row (a list, a picture, a paragraph) stands
 * on one in a `Plate.Block`.
 */
export function Plate({ children, flush = false, className }: PlateProps) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-surface border border-border bg-plate",
        flush ? "overflow-hidden" : "px-3.5 py-1.25",
        className,
      )}
    >
      {children}
    </div>
  );
}

function PlateBlock({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("min-w-0 py-2.5", className)}>{children}</div>;
}

Plate.Block = PlateBlock;
