import { useEffect } from "react";
import { useAtomValue, useStore } from "jotai";
import { createLogger } from "@/platform/logger";
import { initializePlugins } from "../runtime/plugin-host";
import { pluginsListFailureAtom } from "../state/installed-plugins";

const log = createLogger("plugins");

function listAgain(): void {
  // initializePlugins records its own failure (pluginsListFailureAtom); this
  // only guards against what it does not catch.
  initializePlugins().catch((error) => log.error("listing installed plugins again failed", error));
}

/**
 * Whether this session could list the installed plugins, for the surface
 * that shows them. A failed listing is not remembered: opening that surface
 * asks again, and `retry` asks on demand.
 */
export function useInstalledPluginsListing(): { failure: Error | null; retry: () => void } {
  const store = useStore();
  const failure = useAtomValue(pluginsListFailureAtom, { store });
  useEffect(() => {
    if (store.get(pluginsListFailureAtom)) listAgain();
  }, [store]);
  return { failure, retry: listAgain };
}
