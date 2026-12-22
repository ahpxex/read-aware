import { answerMarkAnchor, type AnswerMarkAnchor } from "./answer-mark-anchor";
import { ANSWER_MARK_CONTEXT_CHARS } from "./conversation-store";

/**
 * Reading a selection in the transcript as a mark on a reply. A saved reply's
 * element carries `data-answer-message` (its message id), and each of its
 * prose blocks `data-answer-prose`; tool steps, reasoning and cards between
 * them are no prose. A mark is words of one prose block — a mark across a tool
 * step could not be found again where the reply renders as one piece.
 */

export const ANSWER_MESSAGE_ATTR = "data-answer-message";
export const ANSWER_PROSE_ATTR = "data-answer-prose";
export const ANSWER_MARK_ATTR = "data-answer-mark";

export type AnswerSelection = { messageId: string; anchor: AnswerMarkAnchor };

const elementOf = (node: Node): Element | null =>
  node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;

/** The characters of `root`'s text before `(node, offset)`. */
function offsetIn(root: Element, node: Node, offset: number): number {
  const range = root.ownerDocument.createRange();
  range.setStart(root, 0);
  range.setEnd(node, offset);
  return range.toString().length;
}

/** The selection's words as a mark on a saved reply, or null when it is not the words of one reply's prose. */
export function answerSelection(range: Range): AnswerSelection | null {
  if (range.collapsed) return null;
  const startProse = elementOf(range.startContainer)?.closest(`[${ANSWER_PROSE_ATTR}]`);
  const endProse = elementOf(range.endContainer)?.closest(`[${ANSWER_PROSE_ATTR}]`);
  if (!startProse || startProse !== endProse) return null;
  const message = startProse.closest(`[${ANSWER_MESSAGE_ATTR}]`);
  const messageId = message?.getAttribute(ANSWER_MESSAGE_ATTR);
  if (!message || !messageId) return null;
  // The reply's prose as one text, so the context reaches across its blocks.
  let text = "",
    base = 0;
  for (const prose of message.querySelectorAll(`[${ANSWER_PROSE_ATTR}]`)) {
    if (prose.closest(`[${ANSWER_MESSAGE_ATTR}]`) !== message) continue;
    if (prose === startProse) base = text.length;
    text += prose.textContent ?? "";
  }
  const from = base + offsetIn(startProse, range.startContainer, range.startOffset);
  const to = base + offsetIn(startProse, range.endContainer, range.endOffset);
  const anchor = answerMarkAnchor(text, from, to, ANSWER_MARK_CONTEXT_CHARS);
  return anchor ? { messageId, anchor } : null;
}

/** The mark drawn under `target`, if the press landed on one. */
export function answerMarkAt(target: EventTarget | null): { markId: string; messageId: string } | null {
  if (!(target instanceof Element)) return null;
  const mark = target.closest(`mark[${ANSWER_MARK_ATTR}]`);
  const markId = mark?.getAttribute(ANSWER_MARK_ATTR);
  const messageId = mark?.closest(`[${ANSWER_MESSAGE_ATTR}]`)?.getAttribute(ANSWER_MESSAGE_ATTR);
  return markId && messageId ? { markId, messageId } : null;
}
