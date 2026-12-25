import { useEffect } from "react";
import { atom, getDefaultStore, useAtomValue } from "jotai";
import { createLogger } from "@/platform/logger";
import { fetchMarketplaceRegistry, type MarketplaceLoadState } from "../runtime/marketplace";
import { applyWithdrawnPlugins } from "../runtime/plugin-withdrawals";

const log = createLogger("plugins");

/**
 * The marketplace index, fetched while `enabled` and again whenever
 * `refreshToken` changes; a fetch asked for while one is running joins it.
 */
export function useMarketplaceRegistry({ enabled = true, refreshToken = 0 } = {}) {
  const state = useAtomValue(registryAtom);
  useEffect(() => {
    if (enabled) void loadRegistry();
  }, [enabled, refreshToken]);
  return { state, reload: loadRegistry };
}

/**
 * The registry as every view of it sees it (the marketplace tab and the
 * update offers on installed plugins are often mounted together): one load
 * state, and one request at a time, which a load asked for meanwhile joins.
 */
const registryAtom = atom<MarketplaceLoadState>({ status: "loading" });
let inFlight: Promise<void> | undefined;

function loadRegistry(): Promise<void> {
  inFlight ??= (async () => {
    const store = getDefaultStore();
    store.set(registryAtom, { status: "loading" });
    try {
      const { entries, withdrawn } = await fetchMarketplaceRegistry();
      store.set(registryAtom, { status: "ready", entries });
      await applyWithdrawnPlugins(withdrawn);
    } catch (error) {
      log.error("marketplace registry fetch failed", error);
      store.set(registryAtom, { status: "error", error });
    } finally {
      inFlight = undefined;
    }
  })();
  return inFlight;
}
