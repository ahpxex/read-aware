import type { StartView } from "../lib/general-settings";

/** Covers on a shelf: each with its own depth of ink, as no two books look alike. */
const COVERS = [
  "bg-fg/30",
  "bg-fg/12",
  "bg-fg/20",
  "bg-fg/40",
  "bg-fg/15",
  "bg-fg/12",
  "bg-fg/35",
  "bg-fg/15",
  "bg-fg/25",
  "bg-fg/12",
];
/** The lines of a page: two paragraphs, each with its last line short. */
const LINES = ["w-full", "w-full", "w-full", "w-3/5", "w-full", "w-full", "w-2/5"];

/** What the app opens on, drawn small: the shelf's covers under its header, or a page of the book left open. */
export function StartViewPicture({ view }: { view: StartView }) {
  if (view === "shelf")
    return (
      <span className="flex h-full flex-col bg-plate">
        <span className="flex h-[16%] shrink-0 items-center justify-center gap-2 border-b border-border">
          <span className="h-0.75 w-5 rounded-full bg-fg/50" />
          <span className="h-0.75 w-5 rounded-full bg-fg/15" />
          <span className="h-0.75 w-5 rounded-full bg-fg/15" />
        </span>
        {/* The second row runs on below the edge, as a shelf does. */}
        <span className="grid grid-cols-5 gap-x-[5%] gap-y-2 px-[7%] pt-[6%]">
          {COVERS.map((ink, index) => (
            <span key={index} className={`aspect-2/3 rounded-fine ${ink}`} />
          ))}
        </span>
      </span>
    );
  return (
    <span className="flex h-full flex-col items-center justify-center gap-[6%] bg-plate px-[27%]">
      <span className="mb-[4%] h-1 w-1/3 rounded-full bg-fg/50" />
      {LINES.map((width, index) => (
        <span key={index} className={`h-0.75 self-start rounded-full bg-fg/20 ${width}`} />
      ))}
    </span>
  );
}
