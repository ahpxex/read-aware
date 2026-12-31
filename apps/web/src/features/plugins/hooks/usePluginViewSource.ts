import { useCallback, useEffect, useRef, useState } from "react";
import type { PluginView } from "../lib/plugin-types";
import { observePluginCallbackOwners, releasePluginCallbacks } from "../runtime/plugin-callback-wire";
import { ownPluginViewClose } from "../lib/plugin-view-close";
import { createLogger } from "@/platform/logger";

const log = createLogger("plugin-views");
const discard = (view: PluginView | null, transferred?: PluginView) => {
  try {
    releasePluginCallbacks(view, transferred);
  } catch (error) {
    log.warn("Unconsumed view cleanup failed", error);
  }
};
/** A view that never got to be shown is over all the same: what it was still writing can stop. */
const turnAway = (view: PluginView | null) => {
  const close = ownPluginViewClose(view?.onClose);
  close.notify("replaced");
  close.dispose();
  discard(view);
};

/**
 * Latest-source wins, including replacement registrations with the same key.
 * `answered` tells a source that has nothing to show (null) from one that has
 * not said yet; a failure is an answer too.
 */
export function usePluginViewSource(
  source: unknown,
  enabled: boolean,
  load: () => PluginView | null | Promise<PluginView | null>,
  onFailure: (error: unknown) => void,
  contextKey?: string,
) {
  const [view, setView] = useState<PluginView | null>(null);
  const [answered, setAnswered] = useState(false);
  const current = useRef<PluginView | null>(null);
  const revision = useRef(0);
  const live = useRef(false);
  const latest = useRef({ load, onFailure });
  latest.current = { load, onFailure };
  const refresh = useCallback(() => {
    if (!live.current) return;
    const request = ++revision.current;
    const loadView = latest.current.load;
    void Promise.resolve()
      .then(async () => {
        if (!live.current || request !== revision.current) return;
        const next = await loadView();
        if (!live.current || request !== revision.current) {
          turnAway(next);
          return;
        }
        const previous = current.current;
        current.current = next;
        setView(next);
        setAnswered(true);
        if (previous !== next) discard(previous, next ?? undefined);
      })
      .catch((error) => {
        log.error("Plugin root view loading failed", error);
        if (!live.current || request !== revision.current) return;
        setAnswered(true);
        latest.current.onFailure(error);
      });
  }, []);
  useEffect(() => {
    live.current = enabled;
    setView(null);
    setAnswered(false);
    let unwatch = () => {};
    try {
      unwatch = observePluginCallbackOwners(source, () => {
        live.current = false;
        revision.current++;
        discard(current.current);
        current.current = null;
        setView(null);
      });
    } catch (error) {
      live.current = false;
      log.warn("Plugin view source is unavailable", error);
    }
    if (enabled) refresh();
    return () => {
      unwatch();
      live.current = false;
      // oxlint-disable-next-line react-hooks/exhaustive-deps -- revision is a generation counter, not a node: cleanup bumps the live value
      revision.current++;
      discard(current.current);
      current.current = null;
    };
  }, [source, enabled, contextKey, refresh]);
  return { view, answered, refresh };
}
