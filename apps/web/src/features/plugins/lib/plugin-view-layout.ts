/**
 * How wide a host container opens for a plugin view. One width for every view
 * squeezed toolbars and lists into a form's column; the vocabulary's kinds
 * already say what a view needs, so the host sizes by kind.
 */
import type { PluginFormField, PluginViewContent } from "./plugin-types";

export type PluginViewSize = "compact" | "standard" | "wide";

/** Fields, prose and a plain-text editor read best in a narrow column. */
const COMPACT_KINDS = new Set<PluginViewContent["kind"]>(["form", "editor", "markdown"]);

/** The width a view gets from its kind: tables need room for their columns. */
export function pluginViewSize(view: Pick<PluginViewContent, "kind"> | null | undefined): PluginViewSize {
  if (!view) return "standard";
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
 * Where a form field sits, matching the app's own settings: a field holding
 * one short value (a switch, a number, a pick from a fixed list) is a settings
 * row with its control trailing; free text, credentials and catalogs that may
 * fall back to typing take the full width under their label.
 */
export function pluginFormFieldLayout(
  field: Pick<PluginFormField, "kind"> & { dynamicOptions?: boolean },
): "row" | "stacked" {
  if (field.kind === "toggle" || field.kind === "number") return "row";
  if (field.kind === "select" && !field.dynamicOptions) return "row";
  return "stacked";
}
