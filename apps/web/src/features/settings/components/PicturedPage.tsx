import { cn } from "@read-aware/ui/cn";

/** The lines of a page, and where the reader marked it: two paragraphs, the mark at the start of the second. */
const LINES = [
  { width: "w-full" },
  { width: "w-full" },
  { width: "w-3/5" },
  { width: "w-full", marked: true },
  { width: "w-4/5", marked: true },
  { width: "w-full" },
  { width: "w-2/5" },
];

/** One page of a book with a passage marked, as the settings' small drawings show it. */
export function PicturedPage({ className }: { className?: string }) {
  return (
    <span className={cn("flex h-full flex-col justify-center", className)}>
      <span className="mb-[6%] h-1 w-1/3 self-center rounded-full bg-fg/50" />
      {LINES.map((line, index) => (
        <span
          key={index}
          className={cn("rounded-fine py-0.75", line.width, line.marked && "bg-[var(--ra-mark-yellow)]")}
        >
          <span className="block h-0.75 rounded-full bg-fg/20" />
        </span>
      ))}
    </span>
  );
}
