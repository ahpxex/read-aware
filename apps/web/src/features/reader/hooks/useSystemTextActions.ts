/**
 * The operating system's text services (`useSystemTextMenuItems`) for the
 * reader's passages: the menus offer them beside the reader's own actions,
 * for the same passage the menu was opened on.
 */
import { useCallback, useRef, type RefObject } from "react";
import { lookUpText, openTextApp, shareText } from "@/platform/text-services";
import type { SelectionActionSource } from "@/features/plugins";
import {
  bindSystemTextHandlers,
  rootRectToViewport,
  useSystemTextFailure,
  type LookUpPlacement,
  type SystemTextHandlers,
  type SystemTextPassage,
} from "@/features/selection";
import type { FoliateView } from "../lib/foliate-engine";
import { liveRangeForCfi, rangePlacement } from "../lib/text-service-placement";

export function useSystemTextActions({
  viewRef,
  readerRootRef,
  passageFor,
}: {
  viewRef: RefObject<FoliateView | null>;
  readerRootRef: RefObject<HTMLElement | null>;
  passageFor: (source: SelectionActionSource) => SystemTextPassage | null;
}): { handlersFor: (source: SelectionActionSource) => SystemTextHandlers } {
  const fail = useSystemTextFailure();
  // Read at action time: a menu outlives the render it was created in.
  const passageForRef = useRef(passageFor);
  passageForRef.current = passageFor;

  /** Where the passage is drawn: its live first line and font when its
   *  section is rendered, else the menu's anchor, else the reader's centre. */
  const placementOf = useCallback(
    (passage: SystemTextPassage): LookUpPlacement => {
      const root = readerRootRef.current;
      const range = passage.cfiRange ? liveRangeForCfi(viewRef.current, passage.cfiRange) : null;
      const live = range && root ? rangePlacement(range, root) : null;
      if (live) return live;
      const rootRect = root?.getBoundingClientRect() ?? { left: 0, top: 0, width: innerWidth, height: innerHeight };
      const anchor = passage.anchorRect ?? {
        left: rootRect.width / 2,
        top: rootRect.height / 2,
        width: 1,
        height: 1,
      };
      return { anchor: rootRectToViewport(anchor, rootRect) };
    },
    [readerRootRef, viewRef],
  );

  /** The surface's passage as it is now, pinned into its handlers
   *  (`bindSystemTextHandlers`): a handler can run after the menu is gone. */
  const handlersFor = useCallback(
    (source: SelectionActionSource): SystemTextHandlers =>
      bindSystemTextHandlers(passageForRef.current(source), {
        lookUpText,
        shareText,
        openTextApp,
        placementOf,
        fail,
      }),
    [fail, placementOf],
  );

  return { handlersFor };
}
