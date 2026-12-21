import { useEffect, useRef, useSyncExternalStore, type RefObject } from "react";
import { useAtomValue } from "jotai";
import { useToast } from "@read-aware/ui";
import type { ConversationTarget } from "@read-aware/core";
import { conversationRuntime, conversationTurnRequests } from "@/domain/conversation-control";
import { describeError, useTranslation } from "@/i18n";
import { pluginDisplayName } from "@/i18n/plugin-text";
import { installedPluginsAtom } from "@/features/plugins";
import { createLogger } from "@/platform/logger";
import type { ChatComposerHandle } from "../components/ChatComposer";
import type { PendingConversationTurn } from "@/domain/conversation-turn-requests";

/** A pending proposal and who made it, in the reader's words. */
export type ConversationTurnProposal = PendingConversationTurn & { from: string };
import type { BookConversation } from "./useBookConversation";

const subscribe = (listener: () => void) => conversationRuntime.observe(listener);
const revision = () => conversationRuntime.revision;
const log = createLogger("conversation-turn-requests");

export function useConversationTurnRequests(
  target: ConversationTarget,
  conversation: BookConversation,
  composerRef: RefObject<ChatComposerHandle | null>,
) {
  const { toast } = useToast(),
    { t } = useTranslation("ai");
  const current = useRef({ conversation, targetId: target.id });
  current.current = { conversation, targetId: target.id };
  useSyncExternalStore(subscribe, revision, revision);
  // The binding is keyed by the target's value; a new object for the same target keeps it.
  const { kind: targetKind, id: targetId } = target;
  useEffect(
    () =>
      conversationTurnRequests.bind(
        { kind: targetKind, id: targetId },
        {
          state: () => ({
            loading:
              current.current.targetId !== targetId ||
              current.current.conversation.isLoading ||
              conversationRuntime.isControlling(targetId),
            ready:
              !current.current.conversation.isLoading &&
              !current.current.conversation.isStreaming &&
              conversationRuntime.canStart(targetId),
            // The transcript by what it holds, not by the array that holds it:
            // reading the same conversation again (its summary or title landed,
            // a sync pull changed nothing here) does not make a proposal stale.
            generation: current.current.conversation.messages.map((message) => message.id).join("\n"),
            canRetry: current.current.conversation.messages.some((message) => message.role === "user"),
          }),
          draft: (text) => composerRef.current?.adoptDraft(text) ?? false,
          send: (text) => current.current.conversation.send(text),
          retry: () => current.current.conversation.retry(),
        },
      ),
    [targetKind, targetId, composerRef],
  );

  const plugins = useAtomValue(installedPluginsAtom);
  const pending = conversationTurnRequests.pending(target.id);
  let request: ConversationTurnProposal | null = null;
  if (pending) {
    // A plugin is named as Settings names it; one no longer listed, by its id.
    const pluginId = pending.owner.startsWith("plugin:") ? pending.owner.slice("plugin:".length) : null;
    const plugin = pluginId ? plugins.find((entry) => entry.manifest.id === pluginId) : undefined;
    const from =
      pending.owner === "agent"
        ? t("chat.turnRequest.agent")
        : plugin
          ? pluginDisplayName(plugin.manifest)
          : (pluginId ?? pending.owner);
    request = { ...pending, from };
  }

  return {
    request,
    accept: (id: string) => {
      try {
        conversationTurnRequests.accept(id);
      } catch (error) {
        log.warn("Could not accept conversation request", error);
        toast({ variant: "destructive", title: t("chat.turnRequest.failed"), description: describeError(error).body });
      }
    },
    dismiss: (id: string) => conversationTurnRequests.dismiss(id),
  };
}
