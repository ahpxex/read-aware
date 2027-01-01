import { getNormalizedSelectionText, getSelectionContext } from "@/features/selection";
import { answerMarkAnchor, locateAnswerMark, type AnswerMarkAnchor } from "./answer-mark-anchor";
import { ANSWER_MARK_CONTEXT_CHARS } from "./conversation-store";

/**
 * Reading a selection in the transcript. What can be selected there and acted
 * on is words: a reply's prose blocks and the reader's own messages carry
 * `data-chat-words`; tool steps, cards, times and buttons between them do
 * not, and a drag that runs over those is cut back to the words it covers. A
 * saved reply's element also carries `data-answer-message` (its message id):
 * its words can be quoted, and marked. A mark is words of one prose block — a
 * mark across a tool step could not be found again where the reply renders as
 * one piece.
 */

export const CHAT_WORDS_ATTR = "data-chat-words";
/** Names every message, asked or answered, saved or not: a search leads to one (`useFoundMessage`). */
export const CHAT_MESSAGE_ATTR = "data-chat-message";
export const ANSWER_MESSAGE_ATTR = "data-answer-message";
export const ANSWER_MARK_ATTR = "data-answer-mark";

const SHOW_TEXT = 0x4;

export type SelectedWords = {
  /** The words with whitespace runs collapsed, as the reader's own selections read. */
  text: string;
  /** The passage around them. */
  context?: string;
  /** The saved reply they are all from; null for the reader's own words, a reply still being written, or several messages. */
  messageId: string | null;
  /** Where they are in that reply, when one prose block holds them: what a mark needs. */
  anchor: AnswerMarkAnchor | null;
  /** The words themselves: the selection without what it ran over around them. */
  range: Range;
  /** The block that holds them all, if one does. */
  block: Element | null;
};

/** The part of `range` inside `element`, or null when they do not meet. */
function within(range: Range, element: Element): Range | null {
  if (!range.intersectsNode(element)) return null;
  const part = element.ownerDocument.createRange();
  part.selectNodeContents(element);
  if (range.compareBoundaryPoints(range.START_TO_START, part) > 0)
    part.setStart(range.startContainer, range.startOffset);
  if (range.compareBoundaryPoints(range.END_TO_END, part) < 0) part.setEnd(range.endContainer, range.endOffset);
  return part;
}

/** A reply's prose blocks, in order. */
const proseOf = (message: Element) => [...message.querySelectorAll(`[${CHAT_WORDS_ATTR}]`)];

/** The mark `range`, inside `block`, would be: its words, and the text around them across the reply's blocks. */
function anchorIn(message: Element, block: Element, range: Range): AnswerMarkAnchor | null {
  const before = range.cloneRange();
  before.selectNodeContents(block);
  before.setEnd(range.startContainer, range.startOffset);
  let text = "";
  let from = 0;
  for (const prose of proseOf(message)) {
    if (prose === block) from = text.length + before.toString().length;
    text += prose.textContent ?? "";
  }
  return answerMarkAnchor(text, from, from + range.toString().length, ANSWER_MARK_CONTEXT_CHARS);
}

/** The words of the transcript `content` that `selected` covers, or null when it covers none. */
export function selectedWords(content: Element, selected: Range): SelectedWords | null {
  if (selected.collapsed) return null;
  const covered = [...content.querySelectorAll(`[${CHAT_WORDS_ATTR}]`)].flatMap((block) => {
    const part = within(selected, block);
    return part?.toString().trim() ? [{ block, part }] : [];
  });
  const first = covered[0];
  const last = covered.at(-1);
  if (!first || !last) return null;
  const range = first.part.cloneRange();
  range.setEnd(last.part.endContainer, last.part.endOffset);
  const message = first.block.closest(`[${ANSWER_MESSAGE_ATTR}]`);
  const oneMessage = message && covered.every(({ block }) => message.contains(block)) ? message : null;
  const block = covered.length === 1 ? first.block : null;
  // Blocks are apart on screen, so their words are apart in the text.
  const text = covered.map(({ part }) => part.toString()).join("\n");
  const words = getNormalizedSelectionText({ toString: () => text } as Selection);
  return {
    text: words,
    context: getSelectionContext(range, words),
    messageId: oneMessage?.getAttribute(ANSWER_MESSAGE_ATTR) || null,
    anchor: oneMessage && block ? anchorIn(oneMessage, block, range) : null,
    range,
    block,
  };
}

/** The mark drawn under `target`, if the press landed on one. */
export function answerMarkAt(target: Element | null): { markId: string; messageId: string } | null {
  const mark = target?.closest(`mark[${ANSWER_MARK_ATTR}]`);
  const markId = mark?.getAttribute(ANSWER_MARK_ATTR);
  const messageId = mark?.closest(`[${ANSWER_MESSAGE_ATTR}]`)?.getAttribute(ANSWER_MESSAGE_ATTR);
  return markId && messageId ? { markId, messageId } : null;
}

/** The elements carrying `value` under `attribute`. Ids are compared, not written into a selector. */
const carrying = (content: Element, attribute: string, value: string) =>
  [...content.querySelectorAll(`[${attribute}]`)].filter((element) => element.getAttribute(attribute) === value);

/** The words a drawn mark covers, or null when it is not on screen. */
export function answerMarkRange(content: Element, markId: string): Range | null {
  const pieces = carrying(content, ANSWER_MARK_ATTR, markId);
  const last = pieces.at(-1);
  if (!pieces[0] || !last) return null;
  const range = content.ownerDocument.createRange();
  range.setStart(pieces[0], 0);
  range.setEnd(last, last.childNodes.length);
  return range;
}

/** Where a saved reply says `text`, or the whole reply when its words changed; null when the reply is not shown. */
export function quotedRange(content: Element, messageId: string, text: string): Range | null {
  const [message] = carrying(content, ANSWER_MESSAGE_ATTR, messageId);
  if (!message) return null;
  const range = content.ownerDocument.createRange();
  const nodes: { node: Text; from: number }[] = [];
  let all = "";
  for (const prose of proseOf(message)) {
    const walker = content.ownerDocument.createTreeWalker(prose, SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      nodes.push({ node, from: all.length });
      all += node.data;
    }
  }
  const found = locateAnswerMark(all, { quote: text, prefix: "", suffix: "", start: 0 });
  const start = found && nodes.findLast(({ from }) => from <= found.from);
  const end = found && nodes.findLast(({ from }) => from < found.to);
  if (found && start && end) {
    range.setStart(start.node, found.from - start.from);
    range.setEnd(end.node, found.to - end.from);
  } else range.selectNodeContents(message);
  return range;
}
