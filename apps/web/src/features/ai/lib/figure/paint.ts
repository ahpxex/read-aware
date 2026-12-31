/**
 * The figure as a picture, for the viewer and the clipboard: the drawing the
 * page shows, painted on a canvas under its title. Painted rather than the
 * page's SVG turned into an image, which would lose the reply's own font.
 */
import { AppError, type DrawnFigure } from "@read-aware/core";
import { layoutFigure } from ".";
import { lineHeight, STRONG, textMarks, wrap, type Drawing, type Ink, type Layout, type Mark } from "./drawing";

/** The interface's colors as they are now, resolved for a canvas. */
export type FigurePalette = Record<Ink, string> & { ground: string };

const INK_TOKENS: Record<Ink, string> = {
  fg: "--color-fg",
  muted: "--color-fg-muted",
  subtle: "--color-fg-subtle",
  inverse: "--color-inverse-fg",
  line: "--color-control",
  hairline: "--color-border-strong",
  surface: "--color-surface",
};
export const inkColor = (ink: Ink) => `var(${INK_TOKENS[ink]})`;

export function paletteOf(element: Element): FigurePalette {
  const style = getComputedStyle(element);
  const color = (token: string) => style.getPropertyValue(token).trim();
  return {
    ground: color("--color-paper"),
    ...(Object.fromEntries(Object.entries(INK_TOKENS).map(([ink, token]) => [ink, color(token)])) as Record<
      Ink,
      string
    >),
  };
}

function paintMark(context: CanvasRenderingContext2D, mark: Mark, palette: FigurePalette, family: string): void {
  if (mark.type === "text") {
    context.font = `${mark.weight} ${mark.size}px ${family}`;
    context.textAlign = mark.anchor === "middle" ? "center" : mark.anchor;
    context.fillStyle = palette[mark.ink];
    context.fillText(mark.text, mark.x, mark.y);
    return;
  }
  const shape = new Path2D(mark.type === "path" ? mark.d : undefined);
  if (mark.type === "rect") shape.roundRect(mark.x, mark.y, mark.width, mark.height, mark.radius);
  if (mark.type === "circle") shape.arc(mark.x, mark.y, mark.radius, 0, Math.PI * 2);
  if (mark.fill) {
    context.fillStyle = palette[mark.fill];
    context.fill(shape);
  }
  if (mark.type !== "circle" && mark.stroke) {
    context.strokeStyle = palette[mark.stroke];
    context.lineWidth = mark.type === "path" ? mark.width : 1;
    context.setLineDash(mark.type === "path" && mark.dash ? [...mark.dash] : []);
    context.stroke(shape);
  }
}

/** Paints a drawing at the context's origin. */
export function paintDrawing(
  context: CanvasRenderingContext2D,
  drawing: Drawing,
  palette: FigurePalette,
  family: string,
): void {
  context.lineCap = "round";
  context.lineJoin = "round";
  for (const mark of drawing.marks) paintMark(context, mark, palette, family);
  for (const gap of drawing.gaps ?? []) context.clearRect(gap.x, gap.y, gap.width, gap.height);
  for (const item of drawing.items) for (const mark of item.marks) paintMark(context, mark, palette, family);
}

const MARGIN = 28;
/** Pixels to a point: sharp when the viewer enlarges it, small enough for a clipboard. */
const DENSITY = 3;

/** The figure as a PNG, laid out afresh for `layout.width`, with its title over it unless the figure starts with it. */
export async function figurePicture(
  figure: DrawnFigure,
  layout: Layout,
  palette: FigurePalette,
  family: string,
): Promise<Blob> {
  const drawing = layoutFigure(figure, layout);
  const title = figure.kind === "map" ? undefined : wrap(figure.title, layout.width, layout, layout.size + 2, STRONG);
  const head = title ? title.height + lineHeight(layout.size) * 0.7 : 0;
  const width = Math.max(drawing.width, title?.width ?? 0) + MARGIN * 2;
  const height = drawing.height + head + MARGIN * 2;
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(width * DENSITY);
  canvas.height = Math.ceil(height * DENSITY);
  const context = canvas.getContext("2d");
  if (!context) throw new AppError("ui/unavailable", "No canvas to paint the figure on");
  context.scale(DENSITY, DENSITY);
  context.translate(MARGIN, MARGIN + head);
  paintDrawing(context, drawing, palette, family);
  context.translate(0, -head);
  if (title) for (const mark of textMarks(title, 0, 0)) paintMark(context, mark, palette, family);
  // Under everything, last: the gaps cut into the lines are filled with it too.
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalCompositeOperation = "destination-over";
  context.fillStyle = palette.ground;
  context.fillRect(0, 0, canvas.width, canvas.height);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) throw new AppError("ui/unavailable", "The figure could not be encoded");
  return blob;
}
