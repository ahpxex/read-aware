import { PageTitle } from "@/features/navigation";
import { useTranslation } from "@/i18n";
import { useAgentThreads } from "../hooks/useAgentThreads";

/**
 * The open conversation's title, in a phone's header. Mounted only where the
 * header shows it: it follows the list of conversations, which names a new one
 * once its first message is stored.
 */
export function AgentPageTitle() {
  const { t } = useTranslation("ai");
  const { threads, activeThreadId, isLoading, loadFailure } = useAgentThreads();
  const thread = threads.find(({ id }) => id === activeThreadId);
  if (!thread && isLoading) return null;
  // Unread, the conversation may well have a title: the page's own name stands in for it.
  if (!thread && loadFailure) return <PageTitle page="agent" />;
  return <PageTitle page="agent" text={thread?.title?.trim() || t("agent.threads.untitled")} />;
}
