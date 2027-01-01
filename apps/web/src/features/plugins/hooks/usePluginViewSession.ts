import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useUnmount } from "@/hooks/useUnmount";
import type { PluginDraftTarget } from "../lib/plugin-draft";
import type { PluginView } from "../lib/plugin-types";
import { usePluginPage } from "../lib/plugin-books-scope";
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
  const change = usePluginPage()?.change;
  useLayoutEffect(() => {
    // A borrowed session belongs to a dialog, which changes the page its parent stands on.
    session.configure({
      ...{ close: onClose, refresh: onRefresh, retired: onRetired, draft: onDraft },
      scope: provided ? undefined : change,
    });
  }, [session, provided, onClose, onRefresh, onRetired, onDraft, change]);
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
  // A page put away keeps its session, with the place the reader had come to in
  // it: cleanup ends what is running, and only unmounting lets the session go.
  const suspended = useRef(-1);
  useLayoutEffect(() => {
    if (provided) return;
    session.resume();
    session.setRoot(view);
    return () => {
      suspended.current = session.suspend();
    };
  }, [session, provided, view]);
  useUnmount(() => owned.disposeIfSuspended(suspended.current));
  return { session, ...useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot) };
}
