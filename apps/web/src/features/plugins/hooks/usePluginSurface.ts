import { createContext, useContext } from "react";

/**
 * What a plugin's view stands on. In a dialog, a popup or on a page of its own
 * it is an ordinary column. On its settings page it is set like the app's own
 * settings: each run of blocks and each section on a plate (`plates`), what
 * holds one short value as a row of it (`plate`), and what is nested deeper as
 * an ordinary column with rows for its fields (`inset`). In a panel beside the
 * book it is a column whose sections are titled quietly, under the panel's own
 * small name (`panel`). A page a block has to itself is a column in which the
 * app's parts stand as they do at home, with nothing around them (`page`).
 */
export type PluginSurface = "column" | "panel" | "page" | "plates" | "plate" | "inset";

export const PluginSurfaceContext = createContext<PluginSurface>("column");

export const usePluginSurface = () => useContext(PluginSurfaceContext);

/** What the first plate of a plugin's settings page is called when the plugin has not named it. */
export const PluginPlateTitleContext = createContext<string | undefined>(undefined);

/** Whether a field is one row of a settings plate. */
export const usePluginFieldRows = () => {
  const surface = useContext(PluginSurfaceContext);
  return surface === "plates" || surface === "plate" || surface === "inset";
};
