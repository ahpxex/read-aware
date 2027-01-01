import { useCallback, useEffect, useRef, useState } from "react";
import type { PluginView } from "../lib/plugin-types";
import { observePluginCallbackOwners, releasePluginCallbacks } from "../runtime/plugin-callback-wire";
import { ownPluginViewClose } from "../lib/plugin-view-close";
import { useUnmount } from "@/hooks/useUnmount";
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

/** One source while it is asked: it ends with another source, with its plugin, or with the component. */
type Held = {
  source: unknown;
  enabled: boolean;
  contextKey?: string;
  /** Its plugin stopped. */
  gone: boolean;
  unwatch: () => void;
};

/**
 * Latest-source wins, including replacement registrations with the same key.
 * `answered` tells a source that has nothing to show (null) from one that has
 * not said yet; a failure is an answer too. A page that is put away and shown
 * again still has its view, and asks again only for what it was waiting for.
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
  const pending = useRef(false);
  const live = useRef(false);
  const held = useRef<Held | null>(null);
  const latest = useRef({ load, onFailure });
  latest.current = { load, onFailure };
  const refresh = useCallback(() => {
    if (!live.current) return;
    const request = ++revision.current;
    const loadView = latest.current.load;
    pending.current = true;
    void Promise.resolve()
      .then(async () => {
        if (!live.current || request !== revision.current) return;
        const next = await loadView();
        if (!live.current || request !== revision.current) {
          turnAway(next);
          return;
        }
        pending.current = false;
        const previous = current.current;
        current.current = next;
        setView(next);
        setAnswered(true);
        if (previous !== next) discard(previous, next ?? undefined);
      })
      .catch((error) => {
        log.error("Plugin root view loading failed", error);
        if (!live.current || request !== revision.current) return;
        pending.current = false;
        setAnswered(true);
        latest.current.onFailure(error);
      });
  }, []);

  const letGo = useCallback(() => {
    held.current?.unwatch();
    held.current = null;
    live.current = false;
    revision.current++;
    pending.current = false;
    discard(current.current);
    current.current = null;
  }, []);

  useEffect(() => {
    const kept = held.current;
    if (kept && kept.source === source && kept.enabled === enabled && kept.contextKey === contextKey) {
      live.current = enabled && !kept.gone;
      if (pending.current) refresh();
    } else {
      letGo();
      setView(null);
      setAnswered(false);
      const next: Held = { source, enabled, contextKey, gone: false, unwatch: () => {} };
      held.current = next;
      live.current = enabled;
      try {
        next.unwatch = observePluginCallbackOwners(source, () => {
          next.gone = true;
          live.current = false;
          revision.current++;
          pending.current = false;
          discard(current.current);
          current.current = null;
          setView(null);
        });
      } catch (error) {
        next.gone = true;
        live.current = false;
        log.warn("Plugin view source is unavailable", error);
      }
      refresh();
    }
    return () => {
      live.current = false;
      // oxlint-disable-next-line react-hooks/exhaustive-deps -- revision is a generation counter, not a node: cleanup bumps the live value
      revision.current++;
    };
  }, [source, enabled, contextKey, refresh, letGo]);
  useUnmount(letGo);
  return { view, answered, refresh };
}
