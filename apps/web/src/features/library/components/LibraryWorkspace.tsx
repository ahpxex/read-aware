import { memo, useState } from "react";
import { useAtomValue } from "jotai";
import { PluginBlockPage } from "@/features/plugins";
import {
  offeredAt,
  offeredBlocksAtom,
  pluginsReadyAtom,
  shelfInsteadAtom,
  type RegisteredBlock,
} from "@/features/plugins/runtime";
import { ShelfHead } from "./ShelfHead";
import { ShelfPageFrame } from "./ShelfPageFrame";
import { ShelfSkeleton, ShelfWall } from "./ShelfWall";

/**
 * The library page: its head and the wall of books, or the page of a plugin the
 * reader chose in its place.
 *
 * Memoized: the app keeps the shelf mounted (hidden) while another page shows,
 * and re-renders on every page switch. What the page shows comes from
 * `ShelfSourceContext`, whose value changes with the library alone, so a switch
 * back reveals the shelf without rebuilding its covers.
 */
export const LibraryWorkspace = memo(function LibraryWorkspace() {
  const chosen = useAtomValue(shelfInsteadAtom);
  const ready = useAtomValue(pluginsReadyAtom);
  const block = useAtomValue(offeredBlocksAtom).find(
    (other) => other.key === chosen && offeredAt(other, "shelf:instead"),
  );
  // One that failed is not tried again until its plugin starts anew: there is always a shelf.
  const [failed, setFailed] = useState<RegisteredBlock["view"] | null>(null);
  if (block && block.view !== failed)
    return <PluginBlockPage block={block} place="shelf:instead" onExit={() => setFailed(() => block.view)} />;
  return (
    <ShelfPageFrame>
      {chosen && !block && !ready ? (
        // Not our page for a moment first: the plugins are still starting.
        <ShelfSkeleton />
      ) : (
        <>
          <ShelfHead />
          <ShelfWall />
        </>
      )}
    </ShelfPageFrame>
  );
});
