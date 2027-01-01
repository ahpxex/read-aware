/**
 * What a plugin draws itself (`drawing` blocks): whose it is, what the app tells
 * it, and what it takes from it. The drawing is a page in a frame with an origin
 * of its own; the policy it runs under comes with its response
 * (`src-tauri/src/plugin_drawing.rs`), and it talks to the app only through
 * `drawing.js`, whose messages are read here. It is one thing among
 * the app's own views, or a page's whole content.
 */
import { pluginCallbackOwner } from "../runtime/plugin-callback-wire";
import type { PluginDrawing, PluginDrawingData } from "./plugin-types";

/** As much as crosses between a drawing and its plugin at once, as JSON: a library of ten thousand books with their covers. */
export const DRAWING_DATA_LIMIT = 4 * 1024 * 1024;
/** As tall as a long page may be: a wall of a library's books. What goes on further scrolls in its frame. */
export const DRAWING_HEIGHT = { min: 40, max: 20_000 } as const;

/** The activation a page belongs to, as the host knows it: never from what the view says. */
export type PluginDrawingOwner = {
  /** The address of a file of the plugin's package. */
  url(page: string): string;
  /** The plugin holds `ui:drawings`. */
  allowed: boolean;
  /** Opens a web address in the reader's browser; absent without `service:network`. */
  openLink?(url: string): Promise<void>;
};

const owners = new WeakMap<AbortSignal, PluginDrawingOwner>();
const bindings = new WeakMap<object, PluginDrawingOwner>();

export function registerPluginDrawingOwner(signal: AbortSignal, owner: PluginDrawingOwner): void {
  owners.set(signal, owner);
}

/** Only the bridge's unforgeable activation identity says whose page a view shows. */
export function bindPluginDrawingOwner(raw: object, normalized: object): PluginDrawingOwner | undefined {
  const signal = pluginCallbackOwner(raw);
  const owner = bindings.get(raw) ?? (signal ? owners.get(signal) : undefined);
  if (owner) bindings.set(normalized, owner);
  return owner;
}

export const pluginDrawingOwner = (view: PluginDrawing): PluginDrawingOwner | undefined => bindings.get(view);

/** A file of the package by its plain path: no address, no way up, no hidden file. */
export const isDrawingPage = (page: unknown): page is string =>
  typeof page === "string" && page.length <= 200 && /^(?:[\w-][\w.-]*\/)*[\w-][\w.-]*\.html$/.test(page);

/** Plain JSON within the limit, copied; undefined for anything else. */
export function drawingData(input: unknown): PluginDrawingData | undefined {
  let text: string | undefined;
  try {
    text = JSON.stringify(input);
  } catch {
    // A cycle or a bigint: no plain data.
    return undefined;
  }
  if (text === undefined || text.length > DRAWING_DATA_LIMIT) return undefined;
  return JSON.parse(text) as PluginDrawingData;
}

export type DrawingKey = Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">;

/** What `drawing.js` says. */
export type DrawingMessage =
  | { type: "ready" }
  | { type: "size"; height: number }
  | { type: "message"; message: PluginDrawingData }
  | { type: "key"; key: DrawingKey }
  | { type: "link"; url: string };

/** One message from a page, checked: the page is the plugin's, so nothing in it is taken on trust. */
export function readDrawingMessage(input: unknown): DrawingMessage | null {
  if (typeof input !== "object" || input === null || (input as { readaware?: unknown }).readaware !== 1) return null;
  const value = input as Record<string, unknown>;
  switch (value.type) {
    case "ready":
      return { type: "ready" };
    case "size":
      return typeof value.height === "number" && Number.isFinite(value.height)
        ? { type: "size", height: value.height }
        : null;
    case "message": {
      const message = drawingData(value.message);
      return message === undefined ? null : { type: "message", message };
    }
    case "link":
      return typeof value.url === "string" && value.url.length <= 2048 && /^https?:\/\//i.test(value.url)
        ? { type: "link", url: value.url }
        : null;
    case "key": {
      const key = value.key as Partial<Record<keyof DrawingKey, unknown>> | null;
      if (typeof key !== "object" || key === null || typeof key.key !== "string" || typeof key.code !== "string")
        return null;
      // Only what is no typing: the page script sends nothing else, and a page's own script could.
      const chord = key.metaKey === true || key.ctrlKey === true;
      if (!chord && key.key !== "Escape") return null;
      return {
        type: "key",
        key: {
          key: key.key.slice(0, 32),
          code: key.code.slice(0, 32),
          metaKey: key.metaKey === true,
          ctrlKey: key.ctrlKey === true,
          altKey: key.altKey === true,
          shiftKey: key.shiftKey === true,
        },
      };
    }
    default:
      return null;
  }
}

/**
 * Whether a key a page tells of can be the reader's: a script can tell of any.
 * The reader's keys go to the page only while its frame has the focus, and a
 * combination, which may do something in the app, only right after the reader
 * touched or typed in the page (a browser tells that to the frame's parents;
 * Escape is the one key it does not count).
 */
export function isReadersKey(frame: HTMLIFrameElement, key: DrawingKey): boolean {
  if (frame.ownerDocument.activeElement !== frame) return false;
  if (!key.metaKey && !key.ctrlKey) return true;
  const { navigator } = frame.ownerDocument.defaultView!;
  // A WebView that cannot say so (Safari before 16.4) passes no combination on.
  return (navigator as { userActivation?: UserActivation }).userActivation?.isActive === true;
}

/** The app's look, for the page's own styles. */
export type DrawingLook = {
  tokens: Record<string, string>;
  dark: boolean;
  reducedMotion: boolean;
  locale: string;
};

/** The names a page's styles use, and the app's own. */
const LOOK_COLORS = {
  "--ra-fg": "--color-fg",
  "--ra-fg-muted": "--color-fg-muted",
  "--ra-fg-subtle": "--color-fg-subtle",
  "--ra-paper": "--color-paper",
  "--ra-surface": "--color-surface",
  "--ra-border": "--color-border",
  "--ra-border-strong": "--color-border-strong",
  "--ra-danger": "--color-danger",
  "--ra-font-sans": "--font-sans",
  "--ra-font-serif": "--font-serif",
} as const;

/** A length of the app's styles in px, as it is where `element` stands. */
function lengthOf(element: Element, length: string): string {
  const ruler = element.ownerDocument.createElement("div");
  ruler.style.cssText = `position:absolute;visibility:hidden;height:${length}`;
  element.parentElement?.append(ruler);
  const { height } = ruler.getBoundingClientRect();
  ruler.remove();
  return `${height}px`;
}

/** How the app looks around `element` now. */
export function drawingLook(element: Element, locale: string): DrawingLook {
  const root = element.ownerDocument.documentElement;
  const style = getComputedStyle(element);
  const tokens: Record<string, string> = {
    "--ra-font-size": style.fontSize,
    // What lies over the end of its page: a phone's navigation, the bar at the edge of a screen.
    "--ra-safe-bottom": lengthOf(element, "var(--ra-safe-bottom, 0px)"),
  };
  for (const [name, own] of Object.entries(LOOK_COLORS)) {
    const value = style.getPropertyValue(own).trim();
    if (value) tokens[name] = value;
  }
  return {
    tokens,
    dark: root.dataset.theme === "dark",
    reducedMotion: root.dataset.motion === "reduced",
    locale,
  };
}

let fonts: Promise<string> | undefined;

/**
 * The app's own typeface for its pages: a frame with an origin of its own
 * cannot load the app's font files, so their Latin faces go along as data.
 * Other scripts use the system's fonts, as they do in the app.
 */
export function drawingFonts(document: Document): Promise<string> {
  return (fonts ??= collectFonts(document).catch(() => {
    // The page then uses the system's sans: nothing of it is lost.
    fonts = undefined;
    return "";
  }));
}

async function collectFonts(document: Document): Promise<string> {
  const faces: { style: CSSStyleDeclaration; url: string }[] = [];
  for (const sheet of Array.from(document.styleSheets)) {
    if (sheet.href && new URL(sheet.href).origin !== document.location.origin) continue;
    for (const rule of Array.from(sheet.cssRules)) {
      if (!(rule instanceof CSSFontFaceRule)) continue;
      const source = /url\(["']?([^"')]+\.woff2)["']?\)/.exec(rule.style.getPropertyValue("src"))?.[1];
      const latin = /U\+0{0,4}(?:-0{0,2}FF)/i.test(rule.style.getPropertyValue("unicode-range"));
      if (!source || !latin || !/^["']?Inter["']?$/.test(rule.style.getPropertyValue("font-family").trim())) continue;
      faces.push({ style: rule.style, url: new URL(source, sheet.href ?? document.location.href).href });
    }
  }
  const rules = await Promise.all(
    faces.map(async ({ style, url }) => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Font answered ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      return `@font-face{font-family:Inter;font-display:swap;font-weight:${style.getPropertyValue("font-weight") || "400"};src:url(data:font/woff2;base64,${btoa(binary)}) format("woff2")}`;
    }),
  );
  return rules.join("\n");
}
