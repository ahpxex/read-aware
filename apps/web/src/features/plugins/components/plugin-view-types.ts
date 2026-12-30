import type { PluginViewResult } from "../lib/plugin-types";

/** The words of a view that a result is about; it opens in a card beside them. */
export type PluginResultAnchor = {
  /** Tells the block that asked which of its words the open card is about. */
  key: string;
  /** Where they are, in client coordinates. */
  rect: { left: number; top: number; width: number; height: number };
};

export type PluginResultOptions = {
  presentation?: "push" | "dialog";
  dialogTitle?: string;
  /** With `dialog`: opens beside these words instead of in the middle of the window. */
  beside?: PluginResultAnchor;
  /** Run without blocking the whole view, for reactive settings writes. */
  background?: boolean;
  /** Host default for data controls; explicit plugin navigation still wins. */
  navigation?: "replace";
};

export type PluginResultRunner = (
  run: () => PluginViewResult | Promise<PluginViewResult>,
  options?: PluginResultOptions,
) => Promise<PluginViewResult>;

/** Sends a plugin-computed list search; the session applies the answer in place. */
export type PluginQueryRunner = (
  query: string,
  run: () => PluginViewResult | Promise<PluginViewResult>,
) => Promise<void>;
