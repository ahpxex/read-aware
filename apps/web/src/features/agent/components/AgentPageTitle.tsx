import { useEffect, useRef } from "react";
import { useAtom } from "jotai";
import { PageTitle } from "@/features/navigation";
import { useTranslation } from "@/i18n";
import { useAgentThreads } from "../hooks/useAgentThreads";
import { threadsPaletteOpenAtom } from "../state/threads-palette";
import { ThreadsList } from "./ThreadsPalette";

/**
 * The open conversation's title, in a phone's header; the others are one tap
 * away, in the list that drops from it. Mounted only where the header shows
 * it: it follows the list of conversations, which names a new one once its
 * first message is stored.
 */
export function AgentPageTitle() {
  const { t } = useTranslation("ai");
  const threads = useAgentThreads();
  const [open, setOpen] = useAtom(threadsPaletteOpenAtom);
  // Leaving the page closes the list, so it does not greet the next visit.
  useEffect(() => () => setOpen(false), [setOpen]);
  const titleRef = useRef<HTMLButtonElement>(null);
  const thread = threads.threads.find(({ id }) => id === threads.activeThreadId);
  if (!thread && threads.isLoading) return null;
  // Unread, the conversation may well have a title: the page's own name stands
  // in for it, and the list says what went wrong.
  const unread = !thread && threads.loadFailure !== null;
  const others = threads.threads.some(({ id }) => id !== threads.activeThreadId);
  return (
    <>
      <PageTitle
        page="agent"
        text={unread ? undefined : thread?.title?.trim() || t("agent.threads.untitled")}
        list={
          // Open, it stays: the last other conversation may just have been deleted from it.
          thread || others || unread || open
            ? { label: t("agent.threads.title"), open, onOpen: () => setOpen(true), triggerRef: titleRef }
            : undefined
        }
      />
      {open && <ThreadsList threads={threads} onClose={() => setOpen(false)} titleRef={titleRef} />}
    </>
  );
}
