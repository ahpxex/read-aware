import type { ReactNode } from "react";
import { Button, EmptyState } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { useAIConfigured } from "../hooks/useAIConfigured";
import { useOpenAISettings } from "../hooks/useOpenAISettings";

/**
 * What an empty conversation offers (`children`), once there is an AI to talk
 * to. Until then it says that one is needed, with the way to choose it, instead
 * of ways in that would only lead to a message that fails.
 */
export function ChatSetupGate({ size, children }: { size?: "default" | "display"; children: ReactNode }) {
  const configured = useAIConfigured();
  return configured ? children : <ChatSetupNotice size={size} />;
}

export function ChatSetupNotice({ size }: { size?: "default" | "display" }) {
  const { t } = useTranslation(["ai", "common"]);
  const openSettings = useOpenAISettings();
  return (
    <EmptyState
      className="py-0"
      size={size}
      title={t("ai:chat.setup.title")}
      description={t("ai:chat.setup.description")}
      action={
        <Button variant="outline" onClick={openSettings}>
          {t("common:actions.openSettings")}
        </Button>
      }
    />
  );
}
