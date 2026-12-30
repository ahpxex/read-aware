/** A stretch of a text: a word, or what stands between two. */
export type SourceToken = { start: number; end: number; word: boolean };

/** Words picked out of a text made of parts: from one place to another, both at word edges. */
export type SourceSpan = { from: { part: number; start: number }; to: { part: number; end: number } };

const words = new Intl.Segmenter(undefined, { granularity: "word" });

const HYPHEN = /^[-\u2010\u2011]$/;

export function sourceTokens(text: string): SourceToken[] {
  const tokens: SourceToken[] = [];
  for (const { index, segment, isWordLike } of words.segment(text)) {
    const last = tokens[tokens.length - 1];
    const before = tokens[tokens.length - 2];
    if (isWordLike && last && before?.word && HYPHEN.test(text.slice(last.start, last.end))) {
      // "cut-and-dried" is one word to look up, not three.
      tokens.pop();
      before.end = index + segment.length;
    } else if (!isWordLike && last && !last.word) last.end = index + segment.length;
    else tokens.push({ start: index, end: index + segment.length, word: isWordLike === true });
  }
  return tokens;
}

export const spanKey = ({ from, to }: SourceSpan) => `${from.part}:${from.start}-${to.part}:${to.end}`;

export function inSpan(span: SourceSpan, part: number, token: SourceToken): boolean {
  const { from, to } = span;
  const startsBefore = from.part < part || (from.part === part && from.start <= token.start);
  const endsAfter = to.part > part || (to.part === part && to.end >= token.end);
  return startsBefore && endsAfter;
}

/** What a span says, and the parts it stands in. */
export function spanText(parts: readonly { source: string }[], { from, to }: SourceSpan) {
  const inside = parts.slice(from.part, to.part + 1).map((part) => part.source);
  const context = inside.join(" ");
  // `to.end` counts from the start of the last part, which ends the context.
  const end = context.length - inside[inside.length - 1]!.length + to.end;
  return { text: context.slice(from.start, end), context };
}
