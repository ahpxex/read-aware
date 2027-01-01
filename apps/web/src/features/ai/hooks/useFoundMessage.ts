import { useEffect, useState } from "react";
import { useAtom } from "jotai";
import type { ChatMessage } from "../lib/chat-types";
import { CHAT_MESSAGE_ATTR } from "../lib/reply-selection";
import { foundMessageAtom } from "../state/found-message";

/** Space left above the message. */
const TOP_GAP = 16;
/** Pictures, formulas and figures above it take their heights within this time. */
const SETTLE_MS = 1_500;
/** The reader taking hold of the list. */
const HOLDS = ["wheel", "touchmove", "pointerdown"];

/**
 * Brings the message a search led to (`foundMessageAtom`) to the top of the
 * transcript that has it, and keeps it there while what is above it is still
 * taking its place. The reader taking hold of the list ends it.
 */
export function useFoundMessage(viewport: HTMLElement | null, messages: readonly ChatMessage[]) {
  const [request, setRequest] = useAtom(foundMessageAtom);
  const [found, setFound] = useState<{ id: string } | null>(null);
  useEffect(() => {
    if (!viewport || !request || !messages.some((message) => message.id === request)) return;
    setFound({ id: request });
    setRequest(null);
  }, [viewport, messages, request, setRequest]);

  useEffect(() => {
    if (!viewport || !found) return;
    const message = [...viewport.querySelectorAll(`[${CHAT_MESSAGE_ATTR}]`)].find(
      (element) => element.getAttribute(CHAT_MESSAGE_ATTR) === found.id,
    );
    if (!message?.parentElement) return;
    const place = () => {
      viewport.scrollTop += message.getBoundingClientRect().top - viewport.getBoundingClientRect().top - TOP_GAP;
    };
    place();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    observer?.observe(message.parentElement);
    const release = () => {
      observer?.disconnect();
      window.clearTimeout(timer);
      for (const type of HOLDS) viewport.removeEventListener(type, release);
    };
    const timer = window.setTimeout(release, SETTLE_MS);
    for (const type of HOLDS) viewport.addEventListener(type, release, { passive: true });
    return release;
  }, [viewport, found]);
}
