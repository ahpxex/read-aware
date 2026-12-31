/**
 * Context 页 = 全局线程的主场（docs/architecture/agent-architecture.md）：跨书对话，
 * 支持多线程 —— 切换与新建在 AppHeader 右侧（新建对话按钮；Threads 打开线程面板
 * ThreadsPalette，与 ⌘K 同一套面板，可搜索、可键盘选择；手机页头显示当前对话的标题，
 * 列表从标题展开，见 AgentPageTitle），页面本身就是对话；当前线程经
 * activeGlobalThreadAtom 会合，记忆不随线程分裂。
 * 跨书的高亮与笔记是独立的一级页面（AnnotationsWorkspace，主导航里的「笔记」）；
 * 记忆不设 GUI，想知道 agent 记住了什么，直接问它。
 */
import { useEffect, useRef } from "react";
import { useAtomValue } from "jotai";
import { useAnswerMarks, useQuoteReply } from "@/features/ai";
import { ChatComposer, type ChatComposerHandle } from "@/features/ai/components/ChatComposer";
import { ChatTranscript } from "@/features/ai/components/ChatTranscript";
import { useGlobalConversation } from "@/features/ai/hooks/useGlobalConversation";
import { activeGlobalThreadAtom } from "@/features/ai/state/global-thread";
import { ChatTurnRequest } from "@/features/ai/components/ChatTurnRequest";
import { useConversationTurnRequests } from "@/features/ai/hooks/useConversationTurnRequests";
import { chordToTokens, resolveBinding } from "@/features/settings";
import { isMobileOS } from "@/platform/environment";
import { shortcutBindingsAtom } from "@/state/ui";
import { useAgentWelcome } from "../hooks/useAgentWelcome";
import { usePageTitleInHeader } from "@/features/navigation";
import { PluginSections } from "@/features/plugins";
import { AgentPageTitle } from "./AgentPageTitle";
import { AgentWelcome } from "./AgentWelcome";
import { ThreadsPalette } from "./ThreadsPalette";

export function AgentWorkspace() {
  const activeThreadId = useAtomValue(activeGlobalThreadAtom);
  const conversation = useGlobalConversation(activeThreadId);
  const answerMarks = useAnswerMarks(activeThreadId);
  const composerRef = useRef<ChatComposerHandle | null>(null);
  const turnRequests = useConversationTurnRequests({ kind: "global", id: activeThreadId }, conversation, composerRef);
  const quoteReply = useQuoteReply({ kind: "global", id: activeThreadId }, conversation.messages, composerRef);
  const bindings = useAtomValue(shortcutBindingsAtom);
  const welcome = useAgentWelcome(activeThreadId);
  const titleInHeader = usePageTitleInHeader();

  // The page IS the chat — focus the composer on entry and on thread switch
  // (a frame later, after the surface has rendered so focus lands cleanly).
  // On a phone the caret brings the keyboard up over half the page, so only a
  // conversation just started takes it: not entry to the page, and not one
  // opened to be read.
  const focusedFor = useRef(isMobileOS() ? activeThreadId : null);
  const toBeRead = isMobileOS() && (conversation.isLoading || conversation.messages.length > 0);
  useEffect(() => {
    if (focusedFor.current === activeThreadId || toBeRead) return;
    const frame = requestAnimationFrame(() => {
      focusedFor.current = activeThreadId;
      composerRef.current?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [activeThreadId, toBeRead]);

  return (
    // Full-width shell so the composer's border-t runs edge to edge; the
    // transcript and composer center their own content to a shared measure.
    // The page is set in the app's own type, like the rest of the app: the
    // content typography setting (a book's face and size, by default) is for
    // reading, so only the reader's chat follows it.
    <div className="ra-motion-page-enter ra-app-content-type flex h-full min-h-0 flex-col">
      {titleInHeader && <AgentPageTitle />}
      <ChatTranscript
        scope="global"
        messages={conversation.messages}
        isLoading={conversation.isLoading}
        loadFailure={conversation.loadFailure}
        onRetryLoad={conversation.retryLoad}
        saveFailure={conversation.saveFailure}
        onRetrySave={conversation.retrySave}
        isStreaming={conversation.isStreaming}
        streamingParts={conversation.streamingParts}
        streamingId={conversation.streamingId}
        status={conversation.status}
        onRetry={conversation.retry}
        onEdit={conversation.edit}
        marks={answerMarks}
        onQuote={quoteReply}
        emptyState={
          <AgentWelcome
            greeting={welcome.greeting}
            suggestions={welcome.suggestions}
            onSuggest={(prompt) => composerRef.current?.adoptDraft(prompt)}
            shortcuts={
              isMobileOS()
                ? null
                : {
                    search: chordToTokens(resolveBinding("search", bindings)),
                    newConversation: chordToTokens(resolveBinding("new-conversation", bindings)),
                  }
            }
            sections={<PluginSections place="agent" className="w-full pt-6 text-left" />}
          />
        }
      />
      <ChatTurnRequest
        surface="global"
        request={turnRequests.request}
        onAccept={turnRequests.accept}
        onDismiss={turnRequests.dismiss}
      />
      <ChatComposer
        target={{ kind: "global", id: activeThreadId }}
        ref={composerRef}
        disabled={conversation.isLoading}
        isStreaming={conversation.isStreaming}
        onSend={conversation.send}
        onStop={conversation.stop}
      />
      {!titleInHeader && <ThreadsPalette />}
    </div>
  );
}
