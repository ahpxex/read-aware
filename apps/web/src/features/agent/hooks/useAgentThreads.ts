import { useCallback, useEffect, useRef, useState } from "react";
import { useAtom, useSetAtom, useStore } from "jotai";
import type { ThreadSummary } from "@read-aware/core";
import { useToast } from "@read-aware/ui";
import { userDomain } from "@/domain";
import { useUndoNotice } from "@/hooks/useUndoNotice";
import { describeError, useTranslation, type ErrorDescription } from "@/i18n";
import { createLogger } from "@/platform/logger";
import {
  activeGlobalThreadAtom,
  discardComposerDraftAtom,
  newGlobalThreadId,
  restoreComposerDraftAtom,
} from "@/features/ai";

const log = createLogger("threads");

export type AgentThreads = {
  threads: ThreadSummary[];
  isLoading: boolean;
  /** The list could not be read: an error, never "no conversations". */
  loadFailure: ErrorDescription | null;
  retry: () => void;
  activeThreadId: string;
  select: (threadId: string) => void;
  remove: (threadId: string) => void;
};

/**
 * The global threads, kept current while the list is on screen: re-read
 * whenever a conversation changes (a new thread's first turn commits, a
 * thread is cleared here or elsewhere), not only when the list opens.
 *
 * Deleting clears the thread's messages (the list shows non-empty threads
 * only, so it drops out); deleting the open thread moves to the next one, or
 * to a fresh thread when none is left. Which thread is open, and which are
 * left, is read when the delete lands, not when it was asked for: the reader
 * may have opened another thread meanwhile. A deleted thread's unsent draft
 * goes with it; one the store refused to delete keeps its draft. For a few
 * seconds the delete can be undone: the thread is back with its draft, and
 * open again if deleting it is what opened another.
 */
export function useAgentThreads(): AgentThreads {
  const { t } = useTranslation(["ai", "common"]);
  const { toast } = useToast();
  const offerUndo = useUndoNotice();
  const store = useStore();
  const [activeThreadId, setActiveThreadId] = useAtom(activeGlobalThreadAtom);
  const discardDraft = useSetAtom(discardComposerDraftAtom);
  const restoreDraft = useSetAtom(restoreComposerDraftAtom);
  const [threads, setThreads] = useState<ThreadSummary[]>([]);
  // The list as last read, for a delete landing after the reader moved on.
  const threadsRef = useRef(threads);
  threadsRef.current = threads;
  const [isLoading, setLoading] = useState(true);
  const [loadFailure, setLoadFailure] = useState<ErrorDescription | null>(null);
  const [request, setRequest] = useState(0);
  const retry = useCallback(() => setRequest((value) => value + 1), []);

  useEffect(() => {
    const lifetime = new AbortController();
    const conversations = userDomain.conversations;
    // Reads can overlap (a retry's and a change's re-read); only the
    // latest one started may land, so a slow older read never overwrites it.
    let latest = 0;
    const load = async () => {
      const read = ++latest;
      const current = () => !lifetime.signal.aborted && read === latest;
      try {
        const next = await conversations.queries.listThreads();
        if (!current()) return;
        setThreads(next);
        setLoadFailure(null);
      } catch (error) {
        if (!current()) return;
        log.warn("Listing conversations failed", error);
        setLoadFailure(describeError(error));
      } finally {
        if (current()) setLoading(false);
      }
    };
    setLoading(true);
    // The observation's first invalidation is the initial read.
    const stop = conversations.events.observeInvalidation(load);
    return () => {
      lifetime.abort();
      stop();
    };
  }, [request]);

  const remove = useCallback(
    (threadId: string) => {
      const { commands } = userDomain.conversations;
      const target = { kind: "global", id: threadId } as const;
      const thread = threadsRef.current.find((item) => item.id === threadId);
      commands.deleteThread(threadId).then(
        ({ deleted }) => {
          const remaining = threadsRef.current.filter((item) => item.id !== threadId);
          const draft = discardDraft(target);
          setThreads((current) => current.filter((item) => item.id !== threadId));
          const movedTo =
            store.get(activeGlobalThreadAtom) === threadId ? (remaining[0]?.id ?? newGlobalThreadId()) : null;
          if (movedTo) setActiveThreadId(movedTo);
          offerUndo({
            title: t("common:undo.conversation"),
            quote: thread?.title ?? thread?.preview,
            undo: async () => {
              await commands.restore(deleted);
              restoreDraft(target, draft);
              if (movedTo && store.get(activeGlobalThreadAtom) === movedTo) setActiveThreadId(threadId);
            },
          });
        },
        (error: unknown) => {
          log.warn("Could not clear conversation", error);
          toast({
            variant: "destructive",
            title: t("agent.threads.deleteFailed"),
            description: describeError(error).body,
          });
        },
      );
    },
    [discardDraft, offerUndo, restoreDraft, setActiveThreadId, store, t, toast],
  );

  return {
    threads,
    isLoading,
    loadFailure,
    retry,
    activeThreadId,
    select: setActiveThreadId,
    remove,
  };
}
