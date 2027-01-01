import type { Book, BookFile, PageColors, PageDetailOptions, PageRegion, PageSource } from "./book.js";
import * as pdfjsLib from "./vendor/pdfjs/pdf.mjs";
import type { PDFPage, PDFDestination, LoadingTask } from "./vendor/pdfjs/pdf.mjs";
import { pdfImageCandidates, readPDFImage } from "./pdf-images.js";
import { readPDFReferences, readPDFPageText } from "./pdf-content.js";
import { detailRegion, regionCovers } from "./pdf-detail.js";
import { getPDFMetadata } from "./pdf-metadata.js";
import { BookParseError, isParseFailure, UnsupportedEncryptionError } from "./errors.js";
import { BookRangeTransport } from "./pdf-transport.js";
import { createPDFPageListLoader, makePDFTOCItem, resolvePDFHref } from "./pdf-navigation.js";

const pdfjsPath = (path: string) => new URL(`vendor/pdfjs/${path}`, import.meta.url).toString();

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsPath("pdf.worker.mjs");

const fetchText = async (url: string): Promise<string> => {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Could not load PDF stylesheet: ${response.status}`);
  return response.text();
};

// Keep module evaluation synchronous. Concurrent reader/background imports in
// WKWebView can otherwise expose makePDF before these top-level awaits finish.
// Page creation owns stylesheet readiness, shares the fetch, and permits retry.
let layerStyles: Promise<string[]> | undefined;
const loadLayerStyles = () =>
  (layerStyles ??= Promise.all([
    fetchText(pdfjsPath("text_layer_builder.css")),
    fetchText(pdfjsPath("annotation_layer_builder.css")),
  ]).catch((error: unknown) => {
    layerStyles = undefined;
    throw error;
  }));

const COVER_MAX_EDGE = 480;
const COVER_SCAN_PAGES = 5;
const COVER_RENDER_BUDGET_MS = 2500;

const canvasToBlob = (canvas: HTMLCanvasElement): Promise<Blob> =>
  new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("Unable to render PDF cover"))), "image/png"),
  );

const thumbnailFromCanvas = async (source: HTMLCanvasElement) => {
  const scale = Math.min(1, COVER_MAX_EDGE / Math.max(source.width, source.height));
  const canvas = document.createElement("canvas");
  canvas.height = Math.max(1, Math.round(source.height * scale));
  canvas.width = Math.max(1, Math.round(source.width * scale));
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Could not create PDF thumbnail context");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);

  const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
  let ink = 0;
  for (let i = 0; i < pixels.length; i += 16) {
    if (pixels[i] < 245 || pixels[i + 1] < 245 || pixels[i + 2] < 245) ink++;
  }
  const samples = pixels.length / 16;
  return {
    blob: await canvasToBlob(canvas),
    meaningful: ink >= Math.max(24, samples * 0.001),
    timedOut: false,
  };
};

const renderCoverPage = async (page: PDFPage, deadline: number) => {
  const remaining = deadline - performance.now();
  if (remaining <= 0) return { blob: null, meaningful: false, timedOut: true };
  const natural = page.getViewport({ scale: 1 });
  const scale = Math.min(1, COVER_MAX_EDGE / Math.max(natural.width, natural.height));
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.height = Math.max(1, Math.round(viewport.height));
  canvas.width = Math.max(1, Math.round(viewport.width));
  const canvasContext = canvas.getContext("2d", { alpha: false });
  if (!canvasContext) throw new Error("Could not create PDF cover context");
  canvasContext.fillStyle = "#fff";
  canvasContext.fillRect(0, 0, canvas.width, canvas.height);
  // READAWARE: `intent: "print"` — display-intent rendering paces itself
  // with requestAnimationFrame, which WKWebView suspends entirely while
  // the window is occluded. A cover is an offscreen thumbnail extracted at
  // import time; drag a batch of PDFs in and switch away, and every cover
  // would silently time out against its budget, leaving the shelf blank
  // until each book's first open. Print intent renders without the
  // animation-frame dependency.
  const task = page.render({ canvas, viewport, intent: "print" });
  const timeout = setTimeout(() => task.cancel(), remaining);
  try {
    await task.promise;
  } catch (error) {
    if (performance.now() >= deadline || (error instanceof Error && error.name === "RenderingCancelledException"))
      return { blob: null, meaningful: false, timedOut: true };
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  return thumbnailFromCanvas(canvas);
};

// READAWARE: page colors, in two forms.
//
// `background` alone is the light case: the page is printed on paper of that
// color. The finished page is multiplied by it, so white comes out as the
// paper and every ink keeps its place on it, tinted the way that paper would
// tint it. Filling the canvas with the color before the page is drawn — the
// cheaper thing, and what this used to do — colors only what the page leaves
// unpainted, and a great many PDFs leave nothing: one made from an ebook or
// a scan paints its own white sheet edge to edge, and stayed white in every
// palette.
//
// `background` + `foreground` is the dark case: black ink cannot be painted
// onto a dark sheet, so the page's tonal range has to be remapped between the
// two colors — paper to `background`, ink to `foreground`, everything between
// interpolated. The page keeps its detail and loses its color.
//
// That remap is done with composite operations, and NOT with a filter. Every
// filter route fails on macOS WKWebView, each in its own quiet way:
//
// - PDF.js's own `render({ pageColors })` assigns an SVG filter to the canvas
//   2D context. `ctx.filter` round-trips and nothing renders differently — and
//   the same is true of the shorthand functions (`grayscale(1) invert(1)`).
//   Canvas filters simply do not run there.
// - The same filter on the canvas *element* via CSS does run — until the canvas
//   gets large. Scroll mode renders a page at fit-width times the device pixel
//   ratio, which on a Retina display is thousands of pixels square, past
//   WebKit's filter-region limit: the output comes back empty and the page
//   vanishes into the background color, which is what a reader sees as "dark
//   mode makes the page disappear".
//
// Composite operations have neither problem, and unlike a pixel loop they stay
// on the GPU. They run once per render — a page turn, a zoom, a palette change
// — never per frame.
const rgbChannels = (color: string): number[] | null => {
  const hex = String(color).trim().replace(/^#/, "");
  const full =
    hex.length === 3 || hex.length === 4
      ? hex
          .slice(0, 3)
          .split("")
          .map((c) => c + c)
          .join("")
      : hex.slice(0, 6);
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return null;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
};

const clampChannel = (value: number) => Math.max(0, Math.min(255, Math.round(value)));

// Both forms are composite operations over the finished page. Each is a plain
// fill the compositor can run on the GPU; the equivalent pixel loop costs a
// third of a second on a Retina-scale page, which a page turn cannot afford.
// Endpoints land exactly: white paper comes out as `background`, and black ink
// as black on light paper, as `foreground` on dark.
const applyPageColors = (context: CanvasRenderingContext2D, canvas: HTMLCanvasElement, pageColors?: PageColors) => {
  if (!pageColors?.background) return;
  const { width, height } = canvas;
  const fill = (style: string) => {
    context.fillStyle = style;
    context.fillRect(0, 0, width, height);
  };
  if (!pageColors.foreground) {
    context.save();
    context.globalCompositeOperation = "multiply";
    fill(pageColors.background);
    context.restore();
    return;
  }
  const fg = rgbChannels(pageColors.foreground);
  const bg = rgbChannels(pageColors.background);
  if (!fg || !bg) return;

  context.save();
  // Drop the color, keeping each pixel's luminosity.
  context.globalCompositeOperation = "saturation";
  fill("hsl(0, 0%, 50%)");
  // Invert, so paper sits at 0 and ink at 1.
  context.globalCompositeOperation = "difference";
  fill("#ffffff");
  // Scale that range down to the distance between the two colors. A palette
  // whose text is darker than its paper in some channel would ask for a
  // negative scale, which cannot be expressed — clamping flattens that
  // channel rather than wrapping it.
  context.globalCompositeOperation = "multiply";
  fill(`rgb(${fg.map((c, i) => clampChannel(c - bg[i])).join(", ")})`);
  // And lift the result onto the background color.
  context.globalCompositeOperation = "lighter";
  fill(`rgb(${bg.map(clampChannel).join(", ")})`);
  context.restore();
};

// READAWARE: per-document selection manager for the text layer — the WebKit
// path of PDF.js's text_layer_builder (PR #17923), adapted to our one page
// per iframe document. Two cooperating tricks:
//
//  - `.selecting` rides on the text layer for the duration of any pointer
//    drag — registered on the DOCUMENT, so a drag that starts on blank paper
//    still counts. The vendored CSS expands `.endOfContent` from "parked
//    below the page" (inset 100% 0 0) to covering it (top: 0), giving the
//    native selection a continuous surface instead of span islands.
//  - on every selectionchange, `.endOfContent` is re-inserted in DOM order
//    next to the selection's MOVING edge, so the boundary the browser
//    extends from always has a contiguous neighbor — the inter-span gaps
//    disappear from the selection model's point of view.
//
// One listener set per document; re-renders (zoom, palette) only swap which
// container/divider the state points at.
type SelectionState = { container: HTMLElement; end: HTMLElement; prevRange: Range | null };
const selectionFixStates = new WeakMap<Document, SelectionState>();
const bindSelectionFixes = (doc: Document, container: HTMLElement, endOfContent: HTMLElement) => {
  const existing = selectionFixStates.get(doc);
  if (existing) {
    existing.container = container;
    existing.end = endOfContent;
    existing.prevRange = null;
    return;
  }
  const state: SelectionState = { container, end: endOfContent, prevRange: null };
  selectionFixStates.set(doc, state);
  const reset = () => {
    state.container.classList.remove("selecting");
    state.prevRange = null;
    // Park the divider back below the page (last in DOM order).
    if (state.end.parentElement) state.container.append(state.end);
  };
  doc.addEventListener("pointerdown", () => state.container.classList.add("selecting"));
  doc.addEventListener("pointerup", reset);
  doc.addEventListener("pointercancel", reset);
  doc.defaultView?.addEventListener("blur", reset);
  doc.addEventListener("selectionchange", () => {
    const selection = doc.getSelection();
    if (!selection || selection.rangeCount === 0) {
      state.prevRange = null;
      return;
    }
    const range = selection.getRangeAt(0);
    // Which edge is moving? If the end boundary matches the previous
    // selection, the user is dragging the start backwards.
    const modifyStart =
      state.prevRange &&
      (range.compareBoundaryPoints(Range.END_TO_END, state.prevRange) === 0 ||
        range.compareBoundaryPoints(Range.START_TO_END, state.prevRange) === 0);
    let anchor: Node | null = modifyStart ? range.startContainer : range.endContainer;
    if (anchor.nodeType === Node.TEXT_NODE) anchor = anchor.parentNode;
    // A selection ending exactly at an element boundary anchors on the
    // PREVIOUS element (upstream's walk, bounded to the layer).
    if (!modifyStart && range.endOffset === 0) {
      do {
        while (anchor && !anchor.previousSibling && anchor !== state.container) {
          anchor = anchor.parentNode;
        }
        if (!anchor || anchor === state.container) break;
        anchor = anchor.previousSibling;
      } while (anchor && !anchor.childNodes.length && anchor !== state.end);
    }
    if (
      anchor &&
      anchor !== state.container &&
      anchor !== state.end &&
      anchor.parentElement &&
      state.container.contains(anchor)
    ) {
      anchor.parentElement.insertBefore(state.end, modifyStart ? anchor : anchor.nextSibling);
    }
    state.prevRange = range.cloneRange();
  });
};

// READAWARE: the raster budget, in canvas pixels. `zoom × devicePixelRatio`
// is unbounded — fit-width on a large Retina window asks a tall scan for a
// 20-megapixel canvas (~90 MB of RGBA) per page, which is where scrolling
// jank and compositor memory pressure come from. Above the budget the page
// rasters at the largest scale that fits and the (generalized) document
// transform upscales the difference; at typical window sizes the budget is
// never hit and rendering is pixel-exact as before.
const MAX_RENDER_PIXELS = 12 * 1024 * 1024;

/** A page not drawn anew for this long lets go of what it was drawn from. */
const PAGE_REST_MS = 1000;
// READAWARE: the sharp overlay drawn over a capped raster's visible part
// (see pdf-detail.ts) — about one Retina 5K screen.
const MAX_DETAIL_PIXELS = 16 * 1024 * 1024;

// READAWARE: what a page document shows. `raster` is the scale its canvas was
// drawn at (device px per page unit), `display` the scale the renderer lays
// the page out at (CSS px per page unit); the document transform maps one to
// the other. Kept apart so a live zoom can re-present the existing raster at
// once (`presentPage`) while the new one is drawn — and so a finished raster
// swaps in with the transform that matches it, never the old canvas under
// the new transform.
type Presentation = { raster: number; display: number };
const presentations = new WeakMap<Document, Presentation>();

const applyPresentation = (doc: Document) => {
  const state = presentations.get(doc);
  if (!state?.raster) return;
  doc.documentElement.style.transformOrigin = "top left";
  doc.documentElement.style.transform = `scale(${state.display / state.raster})`;
};

const presentPage = (doc: Document, scale: number) => {
  const state = presentations.get(doc);
  if (state) state.display = scale;
  else presentations.set(doc, { raster: 0, display: scale });
  applyPresentation(doc);
};

const pageColorsKey = (pageColors?: PageColors) => `${pageColors?.background ?? ""}|${pageColors?.foreground ?? ""}`;

// READAWARE: renders are cancellable (see the fixed-layout scheduler): a page
// scrolled out of the window before its raster finished must release the main
// thread and the PDF worker to pages the reader is actually approaching. A
// cancelled render throws this recognizable name; callers treat it as "not
// rendered", never as damage.
class RenderCancelledError extends Error {
  declare name: string;

  constructor() {
    super("pdf render cancelled");
    this.name = "RenderCancelledError";
  }
}

// READAWARE: a canvas's pixels are freed with the canvas, whenever the garbage
// collector gets to it — and it sees a small object, not the 48 MB behind it.
// Emptied, it gives them back at once. So each canvas no longer shown is
// emptied by whoever takes it down.
const emptyCanvas = (canvas: HTMLCanvasElement | null | undefined) => {
  if (canvas) canvas.width = canvas.height = 0;
};
const dropPage = (doc: Document) => {
  for (const canvas of doc.querySelectorAll("canvas")) emptyCanvas(canvas);
};

// READAWARE: a finished raster as the canvas the page shows. A canvas that can
// still be drawn on is shown from copies of itself: WebKit's compositor keeps
// up to three more surfaces of its size, about 100 MB for a page as wide as a
// laptop's screen, for as long as the page is kept ready. One that shows a
// bitmap is that bitmap and nothing else. The drawn one is emptied.
const presentable = async (drawn: HTMLCanvasElement): Promise<HTMLCanvasElement> => {
  const { width, height } = drawn;
  const shown = document.createElement("canvas");
  shown.width = width;
  shown.height = height;
  const context = shown.getContext("bitmaprenderer");
  if (!context) return drawn;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(drawn);
  } catch (error) {
    // No memory for the copy, or an engine without it: the drawn canvas shows the page as well.
    console.warn("Could not show a page from a bitmap", error);
    return drawn;
  }
  context.transferFromImageBitmap(bitmap);
  emptyCanvas(drawn);
  return shown;
};

type PageViewport = ReturnType<PDFPage["getViewport"]>;

// Draw `viewport` into a new `width` × `height` canvas in the page colors.
// `beforeColors` sees the page as authored, before a dark remap.
const rasterize = async (
  page: PDFPage,
  viewport: PageViewport,
  width: number,
  height: number,
  pageColors?: PageColors,
  signal?: AbortSignal,
  beforeColors?: (canvas: HTMLCanvasElement) => void,
): Promise<HTMLCanvasElement> => {
  // the canvas must be in the `PDFDocument`'s `ownerDocument`
  // (`globalThis.document` by default); that's where the fonts are loaded
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const canvasContext = canvas.getContext("2d");
  if (!canvasContext) throw new Error("Could not create PDF page context");
  // Drawn as authored, on white; the page colors go over the finished page
  // (see above).
  const task = page.render({ canvas, viewport });
  const abortRaster = () => task.cancel();
  signal?.addEventListener("abort", abortRaster, { once: true });
  try {
    await task.promise;
  } catch (error) {
    emptyCanvas(canvas);
    if (signal?.aborted || (error instanceof Error && error.name === "RenderingCancelledException")) {
      throw new RenderCancelledError();
    }
    throw error;
  } finally {
    signal?.removeEventListener("abort", abortRaster);
  }
  beforeColors?.(canvas);
  applyPageColors(canvasContext, canvas, pageColors);
  const shown = await presentable(canvas);
  if (signal?.aborted) {
    emptyCanvas(shown);
    throw new RenderCancelledError();
  }
  return shown;
};

const render = async (
  page: PDFPage,
  doc: Document,
  zoom: number,
  onRendered?: (canvas: HTMLCanvasElement) => void,
  pageColors?: PageColors,
  signal?: AbortSignal,
): Promise<void> => {
  const throwIfAborted = () => {
    if (signal?.aborted) throw new RenderCancelledError();
  };
  throwIfAborted();
  const textStatus = doc.querySelector<HTMLElement>(".textLayer");
  if (textStatus) textStatus.dataset.readawareTextState = "loading";
  const natural = page.getViewport({ scale: 1 });
  let scale = zoom * devicePixelRatio;
  const maxScale = Math.sqrt(MAX_RENDER_PIXELS / (natural.width * natural.height));
  if (scale > maxScale) scale = maxScale;
  // Until the new raster lands, the current one stands in at this scale.
  presentPage(doc, zoom);
  const viewport = page.getViewport({ scale });

  // READAWARE: paint the page document to match, so the moment between the
  // old canvas being replaced and the new one appearing does not flash white.
  doc.documentElement.style.background = pageColors?.background ?? "";
  // The cover thumbnail reuses this canvas, so hand it over before the remap
  // — a cover should look like the book.
  const canvas = await rasterize(page, viewport, viewport.width, viewport.height, pageColors, signal, onRendered);
  const canvasContainer = doc.querySelector("#canvas");
  const container = doc.querySelector<HTMLDivElement>(".textLayer");
  const annotationContainer = doc.querySelector<HTMLDivElement>(".annotationLayer");
  if (!canvasContainer || !container || !annotationContainer) throw new Error("PDF page template is incomplete");
  // The new raster, its scale factor and the transform that presents it
  // land together. Generalized from `1 / devicePixelRatio`: displayed size
  // = raster × transform, the display target being the layout scale — the
  // latest one presented, should a live zoom have moved on meanwhile. The
  // old text layer follows `--scale-factor` until its replacement renders.
  const previousRaster = presentations.get(doc)?.raster;
  presentations.set(doc, { raster: scale, display: presentations.get(doc)?.display ?? zoom });
  doc.documentElement.style.setProperty("--scale-factor", String(scale));
  applyPresentation(doc);
  // A sharp overlay drawn over the previous raster (see renderDetail) stays
  // until its replacement is ready — dropping it would flash the page soft
  // after every settled zoom. Its box is in raster pixels, so it follows the
  // new raster's scale; one drawn in other page colors goes.
  const detail = canvasContainer.querySelector<HTMLCanvasElement>(DETAIL_SELECTOR);
  const mark = detail ? detailMarks.get(detail) : undefined;
  const keep = detail && mark?.colors === pageColorsKey(pageColors) && previousRaster ? detail : null;
  if (keep) placeDetail(keep, scale);
  const replaced = [...canvasContainer.querySelectorAll("canvas")].filter((shown) => shown !== keep);
  canvasContainer.replaceChildren(doc.adoptNode(canvas), ...(keep ? [keep] : []));
  replaced.forEach(emptyCanvas);

  // READAWARE: `TextLayer.render()` APPENDS. Every zoom/resize re-renders the
  // page, so without clearing first the spans stack up — text selects twice
  // over, and, worse, the DOM shape a stored CFI was measured against stops
  // being reproducible. Rebuilding from empty keeps it deterministic.
  container.replaceChildren();
  annotationContainer.replaceChildren();
  const textLayer = new pdfjsLib.TextLayer({
    textContentSource: page.streamTextContent(),
    container,
    viewport,
  });
  const abortText = () => textLayer.cancel();
  signal?.addEventListener("abort", abortText, { once: true });
  try {
    await textLayer.render();
  } catch (error) {
    if (signal?.aborted) throw new RenderCancelledError();
    throw error;
  } finally {
    signal?.removeEventListener("abort", abortText);
  }

  // hide "offscreen" canvases appended to docuemnt when rendering text layer
  // https://github.com/mozilla/pdf.js/blob/642b9a5ae67ef642b9a8808fd9efd447e8c350e2/web/pdf_viewer.css#L51-L58
  for (const canvas of document.querySelectorAll<HTMLCanvasElement>(".hiddenCanvasElement"))
    Object.assign(canvas.style, {
      position: "absolute",
      top: "0",
      left: "0",
      width: "0",
      height: "0",
      display: "none",
    });

  // READAWARE: WebKit-grade text selection, ported from PDF.js's own
  // text_layer_builder (PR #17923) and adapted to one page per iframe
  // document. The previous class toggle "only works in Firefox" (its own
  // TODO said so): the text layer is sparse absolutely-positioned spans,
  // and WebKit's native selection stalls in the gaps — a drag that starts
  // slightly off a line selects nothing, extending across lines glitches.
  const endOfContent = document.createElement("div");
  endOfContent.className = "endOfContent";
  container.append(endOfContent);
  bindSelectionFixes(doc, container, endOfContent);

  throwIfAborted();
  const linkService = {
    goToDestination: () => {},
    getDestinationHash: (dest: string | PDFDestination) => JSON.stringify(dest),
    addLinkAttributes: (link: HTMLAnchorElement, url: string) => {
      link.href = url;
    },
  };
  await new pdfjsLib.AnnotationLayer({ page, viewport, div: annotationContainer, linkService }).render({
    annotations: await page.getAnnotations(),
  });
  throwIfAborted();
  container.dataset.readawareTextState = "ready";
};

// READAWARE: the sharp overlay over a capped raster (see pdf-detail.ts). It
// sits inside `#canvas`, above the page raster and below the text layer, in
// the document's raster-pixel coordinates, and outlives page re-rasters
// until a detail pass replaces or releases it.
const DETAIL_SELECTOR = "canvas[data-detail]";
/** What an overlay shows: `region` of a `page`-sized page (units at scale 1), drawn at `scale`. */
type DetailMark = { scale: number; colors: string; region: PageRegion; page: { width: number; height: number } };
const detailMarks = new WeakMap<HTMLCanvasElement, DetailMark>();

/** Lay an overlay over its region of a page rastered at `raster`. */
const placeDetail = (canvas: HTMLCanvasElement, raster: number) => {
  const mark = detailMarks.get(canvas);
  if (!mark) return;
  const width = mark.page.width * raster;
  const height = mark.page.height * raster;
  Object.assign(canvas.style, {
    position: "absolute",
    left: `${mark.region.left * width}px`,
    top: `${mark.region.top * height}px`,
    width: `${(mark.region.right - mark.region.left) * width}px`,
    height: `${(mark.region.bottom - mark.region.top) * height}px`,
  });
};

const renderDetail = async (page: PDFPage, options: PageDetailOptions): Promise<void> => {
  const { doc, scale: zoom, pageColors, signal, visible } = options;
  if (signal?.aborted) throw new RenderCancelledError();
  const container = doc.querySelector("#canvas");
  const current = container?.querySelector<HTMLCanvasElement>(DETAIL_SELECTOR) ?? null;
  const raster = presentations.get(doc)?.raster;
  const scale = zoom * devicePixelRatio;
  // Off screen, not rastered yet, or rastered exactly at this scale: no
  // overlay. The page raster reaches `scale` whenever the budget allows it,
  // computed the same way, so equality is exact.
  if (!visible || !container || !raster || scale <= raster) {
    current?.remove();
    emptyCanvas(current);
    return;
  }
  const colors = pageColorsKey(pageColors);
  const mark = current ? detailMarks.get(current) : undefined;
  if (mark && mark.scale === scale && mark.colors === colors && regionCovers(mark.region, visible)) return;

  const viewport = page.getViewport({ scale });
  const region = detailRegion(visible, viewport.width, viewport.height, MAX_DETAIL_PIXELS);
  const x0 = Math.floor(region.left * viewport.width);
  const y0 = Math.floor(region.top * viewport.height);
  const x1 = Math.ceil(region.right * viewport.width);
  const y1 = Math.ceil(region.bottom * viewport.height);
  if (x1 <= x0 || y1 <= y0) return;
  const canvas = await rasterize(
    page,
    page.getViewport({ scale, offsetX: -x0, offsetY: -y0 }),
    x1 - x0,
    y1 - y0,
    pageColors,
    signal,
  );
  // The page may have been rastered anew meanwhile; place against the
  // raster it shows now.
  const now = presentations.get(doc)?.raster;
  if (!now || scale <= now || !container.isConnected) {
    emptyCanvas(canvas);
    return;
  }
  canvas.dataset.detail = "";
  detailMarks.set(canvas, {
    scale,
    colors,
    region: {
      left: x0 / viewport.width,
      top: y0 / viewport.height,
      right: x1 / viewport.width,
      bottom: y1 / viewport.height,
    },
    page: { width: viewport.width / scale, height: viewport.height / scale },
  });
  placeDetail(canvas, now);
  const replaced = container.querySelector<HTMLCanvasElement>(DETAIL_SELECTOR);
  replaced?.remove();
  emptyCanvas(replaced);
  container.append(doc.adoptNode(canvas));
};

/** `drawing` is told of all work that needs the page's decoded pictures, for as long as it goes on. */
const renderPage = async (
  page: PDFPage,
  drawing: <T>(draw: () => Promise<T>) => Promise<T>,
  onRendered?: (canvas: HTMLCanvasElement) => void,
): Promise<PageSource> => {
  const [textLayerBuilderCSS, annotationLayerBuilderCSS] = await loadLayerStyles();
  const viewport = page.getViewport({ scale: 1 });
  const src = URL.createObjectURL(
    new Blob(
      [
        `
        <!DOCTYPE html>
        <html lang="en">
        <meta charset="utf-8">
        <meta name="viewport" content="width=${viewport.width}, height=${viewport.height}">
        <style>
        html, body {
            margin: 0;
            padding: 0;
        }
        /*
        https://github.com/mozilla/pdf.js/commit/bd05b255fabfc313b194bfe9a17ccded4d90fb5a
        */
        :root {
          --user-unit: 1;
          --total-scale-factor: calc(var(--scale-factor) * var(--user-unit));
          --scale-round-x: 1px;
          --scale-round-y: 1px;
        }
        ${textLayerBuilderCSS}
        ${annotationLayerBuilderCSS}
        </style>
        <div id="canvas"></div>
        <div class="textLayer"></div>
        <div class="annotationLayer"></div>
    `,
      ],
      { type: "text/html" },
    ),
  );
  const onZoom: NonNullable<PageSource["onZoom"]> = ({ doc, scale, pageColors, signal }) =>
    drawing(() => render(page, doc, scale, onRendered, pageColors, signal));
  const onDetail: NonNullable<PageSource["onDetail"]> = (options) => drawing(() => renderDetail(page, options));
  return { src, onZoom, onPresent: presentPage, onDetail, onDrop: dropPage };
};

export const makePDF = async (file: BookFile) => {
  const failure = Promise.withResolvers<never>();
  let loadingTask: LoadingTask | undefined;
  const transport = new BookRangeTransport(file, (error) => {
    failure.reject(error);
    // PDF.js has no range-error callback. Destroying the task rejects its
    // pending worker requests rather than leaving the reader waiting forever.
    void loadingTask?.destroy().catch((error: unknown) => console.error(error));
  });
  loadingTask = pdfjsLib.getDocument({
    range: transport,
    // READAWARE: every range request is a disk read across the IPC bridge.
    // The defaults are built for HTTP: 64 KiB chunks and an eager
    // background fetch of the ENTIRE file "while idle" — for a 175 MB
    // scan that is ~2700 sequential bridge round-trips flooding the same
    // channel the visible page's render is trying to use, which is
    // exactly the "first page takes forever" starvation. Demand-driven
    // fetches only, in chunks big enough that one page's image costs a
    // couple of round-trips.
    disableAutoFetch: true,
    disableStream: true,
    rangeChunkSize: 1 << 20,
    cMapUrl: pdfjsPath("cmaps/"),
    standardFontDataUrl: pdfjsPath("standard_fonts/"),
    wasmUrl: pdfjsPath("wasm/"),
    isEvalSupported: false,
  });
  const pdf = await Promise.race([loadingTask.promise, failure.promise]).catch((error: unknown) => {
    // READAWARE: PDF.js tells these by their names, the app by their codes.
    const name = error instanceof Error ? error.name : "";
    if (name === "PasswordException") throw new UnsupportedEncryptionError("PDF");
    if (name === "InvalidPDFException") throw new BookParseError(`Invalid PDF: ${String(error)}`);
    throw error;
  });
  // READAWARE: what a damaged file says about itself is not worth its pages;
  // a file that can no longer be reached fails as it did.
  const ifReadable = async <T>(read: Promise<T>): Promise<T | null> => {
    try {
      return await read;
    } catch (error) {
      if (!transport.stopped) {
        console.warn("PDF metadata or outline cannot be read", error);
        return null;
      }
      await pdf.destroy();
      throw error;
    }
  };
  const data = await ifReadable(pdf.getMetadata());
  const metadata = getPDFMetadata(data?.metadata ?? null, data?.info ?? {});
  const toc = (await ifReadable(pdf.getOutline()))?.map(makePDFTOCItem);
  // READAWARE: a page the file does not hold is damaged, and a page that says
  // so stands in its place (`loadSection`).
  const getPage = async (number: number): Promise<PDFPage> => {
    try {
      return await pdf.getPage(number);
    } catch (error) {
      if (transport.stopped) throw error;
      throw new BookParseError(`PDF page ${number} cannot be read: ${String(error)}`);
    }
  };

  // READAWARE: PDF.js keeps every image a page decoded, and the page's drawing
  // instructions, until that page's `cleanup` is called, and it never calls it
  // for a page drawn on screen: left alone, a scanned book grows by tens of
  // megabytes a page for as long as it is read. So the pages in use are
  // counted, and the last one to let go of a page cleans it up. A render still
  // winding down is not cut short; PDF.js cleans up behind it.
  // A page on screen needs none of that either once it is drawn: it is cleaned
  // up as soon as it has rested, and decoded again if it is ever drawn again,
  // which a zoom or a change of colors does.
  type OpenPage = {
    uses: number;
    page: Promise<PDFPage>;
    source?: Promise<PageSource>;
    working: number;
    rest?: ReturnType<typeof setTimeout>;
  };
  const openPages = new Map<number, OpenPage>();
  let destroyed = false;
  const holdPage = (i: number): OpenPage => {
    if (destroyed) throw new Error("PDF document was closed");
    let open = openPages.get(i);
    if (!open) openPages.set(i, (open = { uses: 0, page: getPage(i + 1), working: 0 }));
    open.uses++;
    return open;
  };
  // A page or source that failed has nothing to free; whoever asked for it has the error.
  const revokeSource = (open: OpenPage) =>
    void open.source?.then(({ src }) => URL.revokeObjectURL(src)).catch(() => {});
  const letGoOfPage = (i: number) => {
    const open = openPages.get(i);
    if (!open || --open.uses > 0) return;
    openPages.delete(i);
    clearTimeout(open.rest);
    revokeSource(open);
    void open.page
      .then((page) => {
        // Taken up again meanwhile, it is the next one's to clean up.
        if (!destroyed && !openPages.has(i)) page.cleanup();
      })
      // The page never loaded: whoever asked for it has the error, and there is nothing to clean up.
      .catch(() => {});
  };
  const working = async <T>(i: number, open: OpenPage, work: () => Promise<T>): Promise<T> => {
    clearTimeout(open.rest);
    open.working++;
    try {
      return await work();
    } finally {
      if (--open.working === 0 && openPages.get(i) === open)
        open.rest = setTimeout(() => {
          void open.page
            .then((page) => {
              if (!destroyed && !open.working && openPages.get(i) === open) page.cleanup();
            })
            // The page never loaded: whoever asked for it has the error, and there is nothing to clean up.
            .catch(() => {});
        }, PAGE_REST_MS);
    }
  };
  const withPage = async <T>(i: number, use: (page: PDFPage) => Promise<T>): Promise<T> => {
    const open = holdPage(i);
    try {
      return await working(i, open, async () => use(await open.page));
    } finally {
      letGoOfPage(i);
    }
  };

  const renderedCovers = new Map<number, Promise<Awaited<ReturnType<typeof thumbnailFromCanvas>> | null>>();
  const captureCover = (i: number, canvas: HTMLCanvasElement) => {
    // `getCover` looks at no page past these.
    if (destroyed || i >= COVER_SCAN_PAGES || renderedCovers.has(i)) return;
    renderedCovers.set(
      i,
      thumbnailFromCanvas(canvas).catch((error: unknown) => {
        console.warn("Could not capture rendered PDF cover", error);
        return null;
      }),
    );
  };
  const getPageList = createPDFPageListLoader(pdf, () => destroyed);
  const sections = Array.from({ length: pdf.numPages }, (_, i) => ({
    id: `page:${i + 1}`,
    load: async () => {
      const open = holdPage(i);
      try {
        const source = await (open.source ??= open.page.then((page) =>
          renderPage(
            page,
            (draw) => working(i, open, draw),
            (canvas) => captureCover(i, canvas),
          ),
        ));
        if (destroyed) throw new Error("PDF document was closed");
        return source;
      } catch (error) {
        letGoOfPage(i);
        throw error;
      }
    },
    unload: () => letGoOfPage(i),
    getImages: async (signal?: AbortSignal) => {
      signal?.throwIfAborted();
      return withPage(i, async (page) => (await pdfImageCandidates(page, signal)).map(() => ({ alt: "" })));
    },
    readImage: async (index: number, signal?: AbortSignal) => {
      signal?.throwIfAborted();
      return withPage(i, (page) => readPDFImage(page, index, signal));
    },
    getReferences: async (signal?: AbortSignal) => {
      signal?.throwIfAborted();
      return withPage(i, (page) => readPDFReferences(page, signal));
    },
    getText: async (signal?: AbortSignal) => {
      signal?.throwIfAborted();
      return withPage(i, (page) => readPDFPageText(page, signal));
    },
    size: 1000,
  }));
  const splitTOCHref = async (href: string): Promise<[string, null] | null> => {
    const target = await resolvePDFHref(pdf, href);
    return target ? [sections[target.index].id, null] : null;
  };
  const getCover = async () => {
    // The first visible page has already paid the decode cost. Reuse its
    // canvas when possible rather than decoding a large scan twice.
    for (let i = 0; i < COVER_SCAN_PAGES; i++) {
      const cached = await renderedCovers.get(i);
      if (cached?.meaningful) return cached.blob;
    }

    const count = Math.min(pdf.numPages, COVER_SCAN_PAGES);
    const deadline = performance.now() + COVER_RENDER_BUDGET_MS;
    for (let i = 1; i <= count; i++) {
      const page = await getPage(i).catch((error: unknown) => {
        if (isParseFailure(error)) return null;
        throw error;
      });
      if (!page) continue;
      const rendered = await renderCoverPage(page, deadline);
      if (rendered.meaningful) return rendered.blob;
      if (rendered.timedOut) break;
    }
    return null;
  };
  return {
    metadata,
    toc,
    sections,
    getPageList,
    rendition: { layout: "pre-paginated" },
    isExternal: (uri: string) => /^\w+:/i.test(uri),
    resolveHref: (href: string) => resolvePDFHref(pdf, href),
    splitTOCHref,
    getTOCFragment: (doc: Document) => doc.documentElement,
    getCover,
    destroy: async () => {
      if (destroyed) return;
      destroyed = true;
      transport.abort();
      for (const open of openPages.values()) revokeSource(open);
      openPages.clear();
      renderedCovers.clear();
      await pdf.destroy();
    },
  } satisfies Book;
};
