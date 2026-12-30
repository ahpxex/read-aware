import { cn } from "@read-aware/ui/cn";
import { PicturedPage } from "./PicturedPage";

const ANSWER = ["w-full", "w-11/12", "w-full", "w-1/2"];

/** What a model is for, drawn small: a passage marked in a book, a question about it, and the answer beside the page. */
export function ReadingAlongPicture() {
  return (
    <div aria-hidden="true" className="flex justify-center px-6 pt-8 pb-7">
      <span className="flex aspect-5/2 w-full max-w-104 overflow-hidden rounded-surface border border-border-strong bg-plate">
        <PicturedPage className="w-[58%] px-[8%]" />
        <span className="flex flex-1 flex-col justify-center gap-[8%] border-l border-border-strong px-[5%]">
          <span className="flex w-4/5 flex-col gap-1.5 self-end rounded-control bg-fg/8 px-2 py-2">
            <span className="h-1 w-full rounded-fine bg-[var(--ra-mark-yellow)]" />
            <span className="h-0.75 w-3/5 rounded-full bg-fg/50" />
          </span>
          <span className="flex flex-col gap-1.5">
            {ANSWER.map((width, index) => (
              <span key={index} className={cn("h-0.75 rounded-full bg-fg/20", width)} />
            ))}
          </span>
        </span>
      </span>
    </div>
  );
}
