/**
 * How wide a host container opens for a plugin view. One width for every view
 * squeezed toolbars and lists into a form's column; the vocabulary's kinds
 * already say what a view needs, so a dialog sizes by kind unless the plugin
 * declared `size` (Views 1.13). The width is read from the view a container
 * opens with; pushed views and live snapshots never resize it.
 */
import type { PluginFormField, PluginView, PluginViewContent } from "./plugin-types";

export type PluginViewSize = NonNullable<PluginView["size"]>;

const SIZES: readonly PluginViewSize[] = ["compact", "standard", "wide"];

/** Fields, prose and a plain-text editor read best in a narrow column. */
const COMPACT_KINDS = new Set<PluginViewContent["kind"]>(["form", "editor", "markdown"]);

/**
 * The plugin's own size hint, when it declared a valid one. Hosts may hold the
 * view before validation; an invalid hint fails validation in the renderer, so
 * here it only falls back.
 */
export function declaredPluginViewSize(view: { size?: unknown } | null | undefined): PluginViewSize | undefined {
  const size = view?.size;
  return SIZES.includes(size as PluginViewSize) ? (size as PluginViewSize) : undefined;
}

/** A dialog's width: the plugin's hint, else the kind's — tables need room for their columns. */
export function pluginViewSize(
  view: (Pick<PluginViewContent, "kind"> & { size?: unknown }) | null | undefined,
): PluginViewSize {
  if (!view) return "standard";
  const declared = declaredPluginViewSize(view);
  if (declared) return declared;
  if (view.kind === "table") return "wide";
  return COMPACT_KINDS.has(view.kind) ? "compact" : "standard";
}

/** Dialog panel widths, capped by the dialog's own viewport padding. */
export const PLUGIN_DIALOG_WIDTH: Record<PluginViewSize, string> = {
  compact: "max-w-md",
  standard: "max-w-xl",
  wide: "max-w-3xl",
};

/**
 * Popup panel widths. A popup hangs off a header button, so without a hint it
 * keeps one standard width whatever the kind; the window edge caps every size.
 */
export const PLUGIN_POPOVER_WIDTH: Record<PluginViewSize, string> = {
  compact: "w-[22rem]",
  standard: "w-[28rem]",
  wide: "w-[40rem]",
};

/**
 * Where a form field sits, matching the app's own settings: a field holding
 * one short value (a switch, a number, a time, a pick from a fixed list) is a settings
 * row with its control trailing; free text, credentials and catalogs that may
 * fall back to typing take the full width under their label.
 */
export function pluginFormFieldLayout(
  field: Pick<PluginFormField, "kind"> & { dynamicOptions?: boolean },
): "row" | "stacked" {
  if (field.kind === "toggle" || field.kind === "number" || field.kind === "time") return "row";
  if (field.kind === "select" && !field.dynamicOptions) return "row";
  return "stacked";
}
