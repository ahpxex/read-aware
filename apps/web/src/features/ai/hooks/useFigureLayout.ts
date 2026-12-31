import { useLayoutEffect, useMemo, useState } from "react";
import type { DrawnFigure } from "@read-aware/core";
import { useTranslation } from "@/i18n";
import { layoutFigure, type Layout } from "../lib/figure";
import { measureIn } from "../lib/figure/measure";

/** The panel beside a book at its usual width, for the first frame and where nothing is measured. */
const PANEL_WIDTH = 312;
/** From here on a reply has the room of a page. */
const WIDE = 480;

type Type = { width: number; size: number; family: string; fonts: number };

/**
 * Lays a figure out for the room its reply gives it, in the reply's own type,
 * and again when either changes: `frameRef` goes on what holds the figure,
 * `sampleRef` on a few letters in it, whose size tells of a new text size, a
 * new font, and a font that has only just arrived.
 */
export function useFigureLayout(figure: DrawnFigure) {
  const { i18n } = useTranslation("ai");
  const [frame, frameRef] = useState<HTMLElement | null>(null);
  const [sample, sampleRef] = useState<HTMLElement | null>(null);
  const [type, setType] = useState<Type>({ width: PANEL_WIDTH, size: 14, family: "sans-serif", fonts: 0 });

  useLayoutEffect(() => {
    if (!frame || !sample) return;
    let letters = 0;
    let fonts = 0;
    const read = () => {
      const style = getComputedStyle(frame);
      const now = sample.offsetWidth;
      // The same family can measure differently once its file is here.
      if (now !== letters) fonts++;
      letters = now;
      const next: Type = {
        width: Math.floor(frame.clientWidth) || PANEL_WIDTH,
        size: Number.parseFloat(style.fontSize) || 14,
        family: style.fontFamily || "sans-serif",
        fonts,
      };
      setType((current) =>
        (Object.keys(next) as (keyof Type)[]).every((key) => current[key] === next[key]) ? current : next,
      );
    };
    read();
    const observer = new ResizeObserver(read);
    observer.observe(frame);
    observer.observe(sample);
    return () => observer.disconnect();
  }, [frame, sample]);

  const layout = useMemo<Layout>(() => {
    const number = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 20 });
    return {
      width: type.width,
      size: type.width >= WIDE ? type.size : Math.max(12, type.size - 1),
      measure: measureIn(type.family),
      number: (value) => number.format(value),
    };
  }, [type, i18n.language]);
  const drawing = useMemo(() => layoutFigure(figure, layout), [figure, layout]);
  return { frame, frameRef, sampleRef, drawing, layout, type };
}
