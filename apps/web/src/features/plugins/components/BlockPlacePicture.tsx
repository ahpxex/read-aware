import { cn } from "@read-aware/ui/cn";
import type { PluginBlockPlace } from "../lib/plugin-types";

const block = "bg-fg/60";
const rest = "bg-fg/12";

const Covers = ({ className, count = 8 }: { className?: string; count?: number }) => (
  <span className={cn("grid flex-1 grid-cols-4 gap-0.5", className)}>
    {Array.from({ length: count }, (_, index) => (
      <span key={index} className={rest} />
    ))}
  </span>
);

const Lines = () => (
  <span className="flex flex-1 flex-col gap-1">
    <span className={cn(rest, "h-1 w-1/2")} />
    <span className={cn(rest, "h-1")} />
    <span className={cn(rest, "h-1 w-3/4")} />
  </span>
);

/** What of the window is the block's. */
function Parts({ place }: { place: PluginBlockPlace }) {
  const whole = <span className={cn(block, "flex-1")} />;
  const strip = <span className={cn(block, "h-2 shrink-0")} />;
  const column = <span className={cn(block, "w-2.5 shrink-0")} />;
  if (place === "page" || place === "shelf:instead" || place === "shelf.wall:instead") return whole;
  if (place === "shelf.wall:start" || place === "shelf.wall:end")
    return (
      <span className="flex flex-1 gap-1">
        {place === "shelf.wall:start" && column}
        <Covers />
        {place === "shelf.wall:end" && column}
      </span>
    );
  if (place === "shelf.wall:above" || place === "stats:above")
    return (
      <>
        {strip}
        {place === "stats:above" ? <Lines /> : <Covers count={4} />}
      </>
    );
  return (
    <>
      <Lines />
      {strip}
    </>
  );
}

/** A window in small with the block in its place, where words alone leave one guessing. */
export function BlockPlacePicture({ place }: { place: PluginBlockPlace }) {
  // The bar over the page stays ours, unless the page is the plugin's.
  const bar = place !== "page" && place !== "shelf:instead";
  return (
    <span
      aria-hidden="true"
      className="flex h-11 w-15 shrink-0 flex-col gap-1 rounded-fine border border-border-strong p-1"
    >
      {bar && <span className={cn(rest, "h-0.5 w-1/3 shrink-0")} />}
      <Parts place={place} />
    </span>
  );
}
