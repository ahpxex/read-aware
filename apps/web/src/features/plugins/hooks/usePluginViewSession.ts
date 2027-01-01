import { useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { PluginDraftTarget } from "../lib/plugin-draft";
import type { PluginView } from "../lib/plugin-types";
import { PluginViewSession } from "../lib/plugin-view-session";

export function usePluginViewSession(
  view: PluginView | null,
  provided: PluginViewSession | undefined,
  {
    onClose,
    onRetired,
    onRefresh,
    onDraft,
    formsLocked = false,
    paused = false,
    drawings,
  }: {
    onClose?: () => void;
    onRetired?: () => void;
    onRefresh?: () => void;
    onDraft?: PluginDraftTarget;
    formsLocked?: boolean;
    paused?: boolean;
    /** Whether what the plugin draws itself may stand here; settled when the view opens. */
    drawings?: boolean;
  },
) {
  const [owned] = useState(() => new PluginViewSession({}, undefined, { drawings }));
  const session = provided ?? owned;
  useLayoutEffect(() => {
    session.configure({ close: onClose, refresh: onRefresh, retired: onRetired, draft: onDraft });
  }, [session, onClose, onRefresh, onRetired, onDraft]);
  // Before the root: a lock and the root it comes with reach the session in
  // one commit, so its forms render them together.
  useLayoutEffect(() => {
    if (!provided) session.setFormsLocked(formsLocked);
  }, [session, provided, formsLocked]);
  useLayoutEffect(() => {
    if (!provided) session.setShown(!paused);
  }, [session, provided, paused]);
  // Unmounting leaves the page: its pending write-through edits go out first,
  // while the session still runs them. Declared before the root effect, whose
  // cleanup suspends the session; a new root alone keeps the drafts instead.
  useLayoutEffect(() => {
    if (provided) return;
    return () => session.flushPendingForms();
  }, [session, provided]);
  useLayoutEffect(() => {
    if (provided) return;
    session.resume();
    session.setRoot(view);
    return () => {
      const epoch = session.suspend();
      // StrictMode's cleanup/setup pair may reuse this owner synchronously.
      // Real unmount invalidates operations immediately and releases next microtask.
      queueMicrotask(() => session.disposeIfSuspended(epoch));
    };
  }, [session, provided, view]);
  return { session, ...useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot) };
}
