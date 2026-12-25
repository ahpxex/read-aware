import { useEffect, useState } from "react";
import { fetchPlugins, type PluginListing } from "../lib/marketplace";

export type PluginsState = { status: "loading" } | { status: "failed" } | { status: "ready"; plugins: PluginListing[] };

/** The marketplace's plugins, read once the page runs in a browser. */
export function usePlugins(): PluginsState {
  const [state, setState] = useState<PluginsState>({ status: "loading" });
  useEffect(() => {
    const leaving = new AbortController();
    fetchPlugins(leaving.signal).then(
      (plugins) => setState({ status: "ready", plugins }),
      (error: unknown) => {
        if (leaving.signal.aborted) return;
        console.error("the plugin marketplace could not be read", error);
        setState({ status: "failed" });
      },
    );
    return () => leaving.abort();
  }, []);
  return state;
}
