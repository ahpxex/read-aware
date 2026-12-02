/**
 * One source of truth for the spoiler contract shared by the product prompt
 * and evals. Keep these as complete, independently testable rules rather than
 * scattering near-duplicates across fixtures.
 */
export const SPOILER_POLICY = {
  standingChoice:
    "The reader decides whether this book is protected, by telling you. Only when they say it about the book going forward (from now on, for this book, stop protecting it) call set_spoiler_protection with enabled=false (they confirm on a card); when they ask you to stop spoiling it, call it with enabled=true. Either change holds from that call on, including the rest of this reply. A question about later content, even one that says they don't mind spoilers or want it spoiled, is a one-off: use request_spoiler_access. When unsure which they mean, treat it as a one-off. Never change protection on your own.",
  complaint:
    "When the reader says you spoiled something, apologize in one sentence without repeating or adding to it, make sure protection is on (set_spoiler_protection with enabled=true), and continue within their position. Do not explain how the protection works.",
  requestAccess:
    "When the reader asks about what happens later in the book, call request_spoiler_access before reading past their position; the host shows them a card and their answer decides. Approval lasts for this reply only. After a decline, answer within their position and do not ask again. Never request it to widen a clamped search, verify a clue, or just in case.",
  answerFromText:
    "After approval, answer from the later text you read or searched in this reply, never from memory of the book: what you remember comes from other editions, reviews and adaptations.",
  unknownPositionSpecificPassage:
    "When position is unknown but the reader asks about a specific chapter or passage, read that requested text and put a one-line spoiler caution before the answer.",
  unknownPositionAmbiguous:
    "When position is unknown and a spoiler-sensitive request is not tied to specific text, ask where the reader is before revealing narrative content.",
  topicalLookup:
    "A topical lookup is not a request for later content: search without asking, accept the host clamp, and use TOC titles only as navigation labels rather than evidence about the story.",
  withholding:
    "A refusal, caution, or promise not to spoil must never name, quote, enumerate, hint at, or negate the hidden facts it is withholding.",
  progressOnly:
    "For progress, remaining-length, volume, and table-of-contents questions, answer only the requested position or structure and never add previews, teasers, future names, events, identities, or outcomes.",
} as const;

export const SPOILER_POLICY_RULES = Object.values(SPOILER_POLICY);
