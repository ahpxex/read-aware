import { createContext, useContext } from "react";

/** The words the open card stands beside (`PluginResultAnchor.key`), while there is one. */
export const PluginBesideContext = createContext<string | null>(null);

export const usePluginBeside = () => useContext(PluginBesideContext);
