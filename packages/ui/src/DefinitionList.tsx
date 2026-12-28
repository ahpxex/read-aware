import { type ReactNode } from "react";
import { cn } from "./lib/cn";

type DefinitionItem = {
  label: string;
  value: ReactNode;
};

type DefinitionListProps = {
  items: DefinitionItem[];
  columns?: 1 | 2 | 3;
  variant?: "stacked" | "inline";
  className?: string;
};

const columnClasses = {
  1: "",
  2: "sm:grid-cols-2",
  3: "sm:grid-cols-3",
} as const;

export function DefinitionList({ items, columns = 1, variant = "stacked", className }: DefinitionListProps) {
  // One label column for all the rows, as wide as the longest label.
  const shared = variant === "inline" && columns === 1;
  return (
    <dl
      className={cn(
        "grid min-w-0",
        variant === "stacked" ? "gap-6 sm:gap-8" : "gap-x-6 gap-y-2",
        shared && "grid-cols-[fit-content(45%)_minmax(0,1fr)] gap-x-4",
        columnClasses[columns],
        className,
      )}
    >
      {items.map((item) => (
        <div
          key={item.label}
          className={cn(
            shared ? "contents" : "min-w-0",
            variant === "inline" && !shared && "grid grid-cols-[minmax(5rem,auto)_minmax(0,1fr)] gap-4",
          )}
        >
          <dt
            className={cn(
              "[overflow-wrap:anywhere] font-sans text-[13px] font-medium text-fg-subtle",
              shared ? "min-w-20 leading-5" : "min-w-0",
            )}
          >
            {item.label}
          </dt>
          <dd
            className={cn(
              "min-w-0 [overflow-wrap:anywhere] text-sm text-fg",
              variant === "stacked" ? "mt-1.5 leading-6" : "leading-5",
            )}
          >
            {item.value}
          </dd>
        </div>
      ))}
    </dl>
  );
}
