/**
 * How wide a host container opens for a plugin view. One width for every view
 * squeezed toolbars and lists into a form's column; the vocabulary's kinds
 * already say what a view needs, so the host sizes by kind.
 */
import type { PluginViewContent } from "./plugin-types";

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
