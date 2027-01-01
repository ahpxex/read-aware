import { useEffect, useRef, useState } from "react";
import { useDisplayMode } from "@/features/settings/runtime";
import type { ChatAssistantPart, ChatMessage } from "../lib/chat-types";
import { arrivalRate, proseLength, revealProse, revealRate, type ArrivalSample } from "../lib/reply-pacing";

interface ReplyPacingOptions {
  messages: ChatMessage[];
  isLoading: boolean;
  isStreaming: boolean;
  streamingParts: ChatAssistantPart[];
  streamingId: string | null;
}

export interface PacedReply {
  /** The transcript to render; the finished reply stays out of it until its prose has been shown. */
  messages: ChatMessage[];
  /** Whether a reply is still on screen as live: streaming, or revealing what it already received. */
  isStreaming: boolean;
  /** The live reply as far as its prose has been revealed. */
  streamingParts: ChatAssistantPart[];
  /** The live reply's id, the same before and after it is finished: what the reader opened in it stays open. */
  streamingId: string | null;
}

interface PacingState {
  /** A turn is being paced: from its start until its reply has been fully shown. */
  active: boolean;
  /** Characters of prose revealed so far. */
  revealed: number;
  /** The last assistant message before the turn began, which is not its reply. */
  baselineId: string | null;
  /** The streaming flag of the previous render, to see a turn begin. */
  wasStreaming: boolean;
}

const lastAssistantId = (messages: ChatMessage[]) => messages.findLast((m) => m.role === "assistant")?.id ?? null;

const replyParts = (message: ChatMessage): ChatAssistantPart[] =>
  message.parts && message.parts.length > 0
    ? message.parts
    : message.content
      ? [{ type: "text", text: message.content }]
      : [];

/**
 * Paces the live reply's prose for the transcript (see `reply-pacing`): text
 * that arrives in bursts is revealed evenly, a little behind the stream. When
 * the turn ends, its saved reply waits until the prose still held back has
 * landed, so the ending never jumps either. Failed turns, and readers who
 * turned motion off (or read on e-ink, where every repaint costs), see the
 * stream exactly as it arrives.
 */
export function useReplyPacing({
  messages,
  isLoading,
  isStreaming,
  streamingParts,
  streamingId,
}: ReplyPacingOptions): PacedReply {
  const { reducedMotion } = useDisplayMode();
  // Mounted onto a turn already under way (a panel opened mid-reply): what
  // has arrived shows at once, and only what follows is paced.
  const [state, setState] = useState<PacingState>(() => ({
    active: isStreaming,
    revealed: isStreaming ? proseLength(streamingParts) : 0,
    baselineId: lastAssistantId(messages),
    wasStreaming: isStreaming,
  }));
  const samplesRef = useRef<ArrivalSample[]>([]);
  const carryRef = useRef(0);

  // A turn starts: reveal its reply from nothing. Adjusted during render, so
  // the first frame of the new turn never shows the previous turn's count.
  let current = state;
  if (isStreaming !== state.wasStreaming) {
    current = isStreaming
      ? { active: true, revealed: 0, baselineId: lastAssistantId(messages), wasStreaming: true }
      : { ...state, wasStreaming: false };
    setState(current);
  }

  const last = messages.at(-1);
  const settling =
    current.active &&
    !isStreaming &&
    !isLoading &&
    last?.role === "assistant" &&
    last.id !== current.baselineId &&
    !last.error;
  const target = isStreaming ? streamingParts : settling && last ? replyParts(last) : null;
  const targetLength = target ? proseLength(target) : 0;
  const paced = Boolean(target) && current.active && !reducedMotion;
  const behind = paced && current.revealed < targetLength;

  // Record when prose arrives, to measure its pace.
  useEffect(() => {
    if (!isStreaming) return;
    const now = performance.now();
    const samples = samplesRef.current;
    if (samples.at(-1)?.length !== targetLength) samples.push({ at: now, length: targetLength });
    if (samples.length > 64) samples.splice(0, samples.length - 64);
  }, [isStreaming, targetLength]);

  useEffect(() => {
    if (isStreaming) return;
    samplesRef.current = [];
  }, [isStreaming]);

  // Reveal frame by frame while text is held back, at a pace set when this
  // text arrived (or the stream ended) and held until the next arrival.
  const revealedRef = useRef(current.revealed);
  revealedRef.current = current.revealed;
  useEffect(() => {
    if (!behind) return;
    const rate = revealRate({
      backlog: targetLength - revealedRef.current,
      arrival: arrivalRate(samplesRef.current, performance.now()),
      ended: !isStreaming,
    });
    let frame = 0;
    let previous = performance.now();
    const tick = (now: number) => {
      const dtMs = Math.min(64, now - previous);
      previous = now;
      const exact = carryRef.current + (rate * dtMs) / 1000;
      const whole = Math.floor(exact);
      carryRef.current = exact - whole;
      if (whole > 0) {
        setState((pacing) => ({ ...pacing, revealed: Math.min(targetLength, pacing.revealed + whole) }));
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [behind, targetLength, isStreaming]);

  // The turn is over for pacing once its reply has been shown in full, failed,
  // or the transcript changed under it (a reload, another conversation). A
  // reply that has not reached this view yet keeps it waiting.
  const replyFailed = last?.role === "assistant" && last.id !== current.baselineId && Boolean(last.error);
  const finished =
    current.active &&
    !isStreaming &&
    (isLoading || reducedMotion || replyFailed || (settling && current.revealed >= targetLength));
  useEffect(() => {
    if (!finished) return;
    carryRef.current = 0;
    setState((pacing) => ({ ...pacing, active: false }));
  }, [finished]);

  if (!paced || !target) return { messages, isStreaming, streamingParts, streamingId };
  const shown = revealProse(target, current.revealed);
  if (isStreaming) return { messages, isStreaming, streamingParts: shown, streamingId };
  if (!behind) return { messages, isStreaming, streamingParts, streamingId };
  return {
    messages: messages.slice(0, -1),
    isStreaming: true,
    streamingParts: shown,
    streamingId: last?.id ?? null,
  };
}
