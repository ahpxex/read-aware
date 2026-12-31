import type { DrawnFigure } from "@read-aware/core";
import type { Drawing, Layout } from "./drawing";
import { layoutFlow } from "./flow";
import { layoutMap } from "./map";
import { layoutCurves, layoutMatrix, layoutTrend } from "./plots";
import { layoutRelations } from "./relations";
import { layoutBars, layoutTimeline } from "./rows";

export type { Drawing, FigureItem, Ink, Layout, Mark, Measure } from "./drawing";

/** Lays a figure out for a width: the same figure, width and font are always the same drawing. */
export function layoutFigure(figure: DrawnFigure, layout: Layout): Drawing {
  switch (figure.kind) {
    case "map":
      return layoutMap(figure, layout);
    case "timeline":
      return layoutTimeline(figure, layout);
    case "relations":
      return layoutRelations(figure, layout);
    case "flow":
      return layoutFlow(figure, layout);
    case "bars":
      return layoutBars(figure, layout);
    case "trend":
      return layoutTrend(figure, layout);
    case "curves":
      return layoutCurves(figure, layout);
    case "matrix":
      return layoutMatrix(figure, layout);
  }
}
