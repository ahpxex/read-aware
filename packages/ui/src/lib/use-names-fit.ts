import { useLayoutEffect, useState, type RefObject } from "react";

/**
 * Whether the names under a row of choices each have room: what is marked
 * `data-name` within `row`, against the width `roomFor` leaves one of them in
 * a row this wide. A caller that finds they have none says the chosen one on
 * the label's line, and keeps the names in the page, without a size, to be
 * measured and read out. `names` is what they are, to measure again as they change.
 */
export function useNamesFit(
  row: RefObject<HTMLElement | null>,
  names: string,
  roomFor: (rowWidth: number) => number,
  enabled: boolean,
): boolean {
  const [fit, setFit] = useState(true);
  useLayoutEffect(() => {
    const element = row.current;
    if (!element || !enabled) {
      setFit(true);
      return;
    }
    const measure = () => {
      const room = roomFor(element.clientWidth);
      setFit([...element.querySelectorAll("[data-name]")].every((name) => name.scrollWidth <= room));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
    // `roomFor` follows from how many names there are.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [row, names, enabled]);
  return fit;
}
