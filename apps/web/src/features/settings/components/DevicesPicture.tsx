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

/** One page of a book, the same on every screen it is drawn on. */
function BookPage({ className }: { className?: string }) {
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

/** What an account is for, drawn small: a computer and a phone open on the same page, with the same mark on it. */
export function DevicesPicture() {
  return (
    <div aria-hidden="true" className="flex items-end justify-center gap-[7%] px-6 pt-8 pb-7">
      <span className="flex w-[46%] max-w-64 flex-col items-center">
        <span className="block aspect-16/10 w-full overflow-hidden rounded-surface border border-border-strong bg-plate">
          <BookPage className="px-[24%]" />
        </span>
        <span className="h-1.5 w-[112%] rounded-b-control bg-fg/25" />
      </span>
      <span className="block aspect-9/18 w-[15%] max-w-20 min-w-14 overflow-hidden rounded-surface border border-border-strong bg-plate">
        <BookPage className="px-[14%]" />
      </span>
    </div>
  );
}
