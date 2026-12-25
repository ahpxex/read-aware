/**
 * The Agent page's thread palette — the container half. Opened from the
 * header's Threads button (`threadsPaletteOpenAtom`); `useAgentThreads` is
 * mounted, and so subscribed to conversation changes, only while it is open.
 * Choosing a thread opens it and closes the palette; deleting keeps it open.
 * Where the header has the page's title, `AgentPageTitle` opens the same list.
 */
import { useEffect, type RefObject } from "react";
import { useAtom } from "jotai";
import { useBackInterceptor } from "@/hooks/useBackInterceptor";
import { useAgentThreads, type AgentThreads } from "../hooks/useAgentThreads";
import { threadsPaletteOpenAtom } from "../state/threads-palette";
import { ThreadsPaletteView } from "./ThreadsPaletteView";

export function ThreadsPalette() {
  const [open, setOpen] = useAtom(threadsPaletteOpenAtom);
  // Leaving the page closes it, so it does not greet the next visit.
  useEffect(() => () => setOpen(false), [setOpen]);
  return open ? <OpenThreadsPalette onClose={() => setOpen(false)} /> : null;
}

function OpenThreadsPalette({ onClose }: { onClose: () => void }) {
  const threads = useAgentThreads();
  return <ThreadsList threads={threads} onClose={onClose} />;
}

/** The threads to choose from, over the window or dropped from the page's title. */
export function ThreadsList({
  threads,
  onClose,
  titleRef,
}: {
  threads: AgentThreads;
  onClose: () => void;
  titleRef?: RefObject<HTMLElement | null>;
}) {
  // Android's back closes the list, not the page under it.
  useBackInterceptor(() => {
    onClose();
    return true;
  });
  return (
    <ThreadsPaletteView
      open
      onClose={onClose}
      threads={threads.threads}
      isLoading={threads.isLoading}
      loadFailure={threads.loadFailure}
      onRetry={threads.retry}
      activeThreadId={threads.activeThreadId}
      onSelect={(threadId) => {
        threads.select(threadId);
        onClose();
      }}
      onDelete={threads.remove}
      titleRef={titleRef}
    />
  );
}
