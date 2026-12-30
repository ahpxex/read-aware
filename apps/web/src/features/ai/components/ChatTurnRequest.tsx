import { ArrowUp, ArrowCounterClockwise, PencilSimple, X } from "@phosphor-icons/react";
import type { ConversationTarget } from "@read-aware/core";
import { Body, Caption, IconButton } from "@read-aware/ui";
import type { ConversationTurnProposal } from "../hooks/useConversationTurnRequests";
import { chatColumnClassName } from "../lib/chat-column";
import { useTranslation } from "@/i18n";

export function ChatTurnRequest({
  surface,
  request,
  onAccept,
  onDismiss,
}: {
  surface: ConversationTarget["kind"];
  request: ConversationTurnProposal | null;
  onAccept(id: string): void;
  onDismiss(id: string): void;
}) {
  const { t } = useTranslation("ai");
  if (!request) return null;
  const label = t(`chat.turnRequest.${request.action}`);
  return (
    <section aria-label={label} className="shrink-0 border-t border-border pt-2 pb-5">
      <div className={chatColumnClassName(surface)}>
        <div className="flex items-center gap-2">
          <div className="min-w-0 flex-1">
            <Body size="sm">{label}</Body>
            <Caption className="break-words">{request.from}</Caption>
          </div>
          <IconButton
            label={t("chat.turnRequest.dismiss")}
            size="sm"
            icon={<X size={16} />}
            onClick={() => onDismiss(request.id)}
          />
          <IconButton
            label={label}
            size="sm"
            icon={
              request.action === "draft" ? (
                <PencilSimple size={16} />
              ) : request.action === "retry" ? (
                <ArrowCounterClockwise size={16} />
              ) : (
                <ArrowUp size={16} />
              )
            }
            onClick={() => onAccept(request.id)}
          />
        </div>
        {request.text && (
          <Body
            size="sm"
            className="mt-1 max-h-40 overflow-y-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
          >
            {request.text}
          </Body>
        )}
      </div>
    </section>
  );
}
