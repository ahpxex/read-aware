import { useEffect } from "react";
import type { FoliateRenderer } from "../lib/foliate-engine";

/** A book closed and opened again within this time finds the pages around it still drawn. */
const REST_AFTER_MS = 2000;

/** Tell the engine whether anyone is reading: at rest, a fixed-layout book keeps only the shown page drawn. */
export function setRendererAtRest(renderer: FoliateRenderer | undefined, atRest: boolean): void {
  if (renderer && "setAtRest" in renderer) renderer.setAtRest(atRest);
}

/**
 * A reader standing by behind the shelf holds its book open but not the pages
 * drawn around the shown one: those of a scan are hundreds of megabytes.
 */
export function useReaderRest(renderer: FoliateRenderer | undefined, standby: boolean): void {
  useEffect(() => {
    if (!standby) {
      setRendererAtRest(renderer, false);
      return;
    }
    const timer = window.setTimeout(() => setRendererAtRest(renderer, true), REST_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [renderer, standby]);
}
