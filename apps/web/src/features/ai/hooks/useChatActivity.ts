import { useId, useState } from "react";
import { useHeldValue } from "@/hooks/useHeldValue";
import { useTranslation } from "@/i18n";
import type { ChatActivityPart } from "../lib/chat-activity";
import { useChatToolLabel } from "./useChatToolLabel";

/**
 * How long the group's header keeps naming one step. Tools often finish in a
 * few milliseconds; without the hold, "Searching the text" and "Thinking…"
 * would flicker through the header faster than anyone can read them.
 */
const STEP_LABEL_HOLD_MS = 600;

/**
 * The activity group stays open while the model is working in it (a tool is
 * running, reasoning streams, or the next round is pending) and folds once that
 * work hands over to the answer. A reader's own toggle wins for the rest of the
 * message; the settled message mounts fresh, so finished turns start folded.
 */
export function useChatActivity(part: ChatActivityPart, streaming: boolean, thinking: boolean, pendingStatus?: string) {
  const { t } = useTranslation("ai");
  const contentId = useId();
  const [override, setOverride] = useState<boolean | undefined>(undefined);
  const running = streaming ? part.tools.find((step) => step.state === "running") : undefined;
  const runningLabel = useChatToolLabel(running?.tool);
  const step = useHeldValue(running ? runningLabel : thinking ? t("chat.thinking") : pendingStatus, STEP_LABEL_HOLD_MS);
  const failed = part.tools.filter((tool) => tool.state === "error").length;
  const interrupted = part.tools.filter((tool) => tool.state === "interrupted").length;
  const busy = step !== undefined;
  const live = busy && !part.precedesProse;
  const expanded = override ?? live;
  const settledLabel = part.tools.length > 0 ? t("chat.tools.calls", { count: part.tools.length }) : t("chat.thought");
  const summary = [
    step,
    part.tools.length > 0 || !busy ? settledLabel : null,
    failed ? t("chat.tools.failures", { count: failed }) : null,
    interrupted ? t("chat.tools.interruptions", { count: interrupted }) : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return { contentId, expanded, live, busy, failed, summary, toggle: () => setOverride(!expanded) };
}
