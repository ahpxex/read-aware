import { useEffect, useRef, useState, type RefObject } from "react";
import { localKV } from "@/platform/local-store";

const STORAGE_KEY = "read-aware-plugin-section-heights";

function storedHeights(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(localKV.getItem(STORAGE_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? (parsed as Record<string, number>) : {};
  } catch {
    // Without what was remembered, the page only makes room later.
    return {};
  }
}

function remember(place: string, height: number) {
  const heights = storedHeights();
  if ((heights[place] ?? 0) === height) return;
  localKV.setItemAfterBackup(STORAGE_KEY, JSON.stringify({ ...heights, [place]: height }));
}

/**
 * The height to keep for what is not there yet, zero once it is `settled`: as
 * high as it last was, the last time the app ran included, so that what stands
 * under it does not jump when it comes.
 */
export function useSettledHeight(place: string, element: RefObject<HTMLElement | null>, settled: boolean): number {
  const [kept, setKept] = useState(() => storedHeights()[place] ?? 0);
  const height = useRef(kept);
  useEffect(() => {
    if (!settled) return;
    const node = element.current;
    height.current = node?.offsetHeight ?? 0;
    remember(place, height.current);
    if (!node) return;
    const observer = new ResizeObserver(() => {
      // Out of sight with its page it has no height, which says nothing about it.
      if (node.offsetHeight || !node.childElementCount) height.current = node.offsetHeight;
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      setKept(height.current);
      remember(place, height.current);
    };
  }, [place, element, settled]);
  return settled ? 0 : kept;
}
