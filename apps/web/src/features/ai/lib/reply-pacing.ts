import type { ChatAssistantPart } from "./chat-types";

/**
 * Reply pacing: models stream prose in uneven bursts (a sentence, a pause, a
 * paragraph), and showing each burst the moment it lands reads as stutter.
 * The transcript instead reveals the prose at the pace it has been arriving,
 * a little behind the stream, so the text flows evenly. These are the pure
 * rules; `useReplyPacing` runs them frame by frame.
 */

/** The slowest the reveal goes while text is waiting, in characters per second. */
export const MIN_REVEAL_RATE = 40;
/** The reveal never trails the stream by more than this much reading time. */
export const MAX_LAG_SECONDS = 0.8;
/** Once the stream has ended, whatever is still held back lands within this. */
export const FINISH_SECONDS = 0.35;
/** How far back the arrival pace is measured. */
export const ARRIVAL_WINDOW_MS = 1500;

/** When the prose shown so far reached a given length. */
export interface ArrivalSample {
  at: number;
  length: number;
}

/** The characters of prose in a turn: only text parts are paced. */
export function proseLength(parts: readonly ChatAssistantPart[]): number {
  let length = 0;
  for (const part of parts) if (part.type === "text") length += part.text.length;
  return length;
}

/**
 * The turn as far as `budget` characters of prose have been revealed. Parts
 * before the prose still being revealed show in full; the prose in progress
 * is cut at the budget; anything after it (a later card, the next tool round)
 * waits until the text before it has been shown, so the order never jumps.
 */
export function revealProse(parts: readonly ChatAssistantPart[], budget: number): ChatAssistantPart[] {
  const shown: ChatAssistantPart[] = [];
  let remaining = Math.max(0, Math.floor(budget));
  for (const part of parts) {
    if (part.type !== "text") {
      shown.push(part);
      continue;
    }
    if (part.text.length <= remaining) {
      remaining -= part.text.length;
      shown.push(part);
      continue;
    }
    // Never split a surrogate pair: half an emoji renders as a replacement glyph.
    let cut = remaining;
    const code = part.text.charCodeAt(cut - 1);
    if (cut > 0 && code >= 0xd800 && code <= 0xdbff) cut -= 1;
    if (cut > 0) shown.push({ ...part, text: part.text.slice(0, cut) });
    break;
  }
  return shown;
}

/**
 * The pace prose has been arriving at, in characters per second: what came in
 * over the recent window, spread over the whole window. Measuring between
 * arrivals instead would read every burst as near-infinite speed.
 */
export function arrivalRate(samples: readonly ArrivalSample[], now: number): number {
  const latest = samples.at(-1);
  if (!latest) return 0;
  const windowStart = now - ARRIVAL_WINDOW_MS;
  const before = samples.findLast((sample) => sample.at <= windowStart);
  return ((latest.length - (before?.length ?? 0)) * 1000) / ARRIVAL_WINDOW_MS;
}

/**
 * The pace to reveal at, in characters per second, set whenever prose arrives
 * (and once more when the stream ends) and held until the next arrival, so
 * each burst flows out at a constant speed instead of easing to a crawl: the
 * arrival pace, never below the minimum, and fast enough that what is held
 * back lands within MAX_LAG_SECONDS (FINISH_SECONDS once the stream ended).
 */
export function revealRate({ backlog, arrival, ended }: { backlog: number; arrival: number; ended: boolean }): number {
  const catchUp = backlog / (ended ? FINISH_SECONDS : MAX_LAG_SECONDS);
  return Math.max(MIN_REVEAL_RATE, arrival, catchUp);
}
