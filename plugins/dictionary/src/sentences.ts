import { segmentTextUnits } from "../../sentence-reader/src/segment";

/** The host shows at most this many pairs. */
const MAX_SENTENCES = 1000;
const LETTER = /[\p{L}\p{N}]/u;

/**
 * A passage as the sentences it is translated and compared by, split as the
 * Sentence Reader plugin does it. A stretch without a letter in it (a stray
 * dash, a list's bullet) goes with the sentence before it.
 */
export function sentencesOf(text: string): string[] {
  let sentences: string[] = [];
  for (const { start, end } of segmentTextUnits({ text, unitId: "sentence" })) {
    const sentence = text.slice(start, end);
    const last = sentences.length - 1;
    if (last >= 0 && (!LETTER.test(sentence) || !LETTER.test(sentences[last]!)))
      sentences[last] = `${sentences[last]} ${sentence}`;
    else sentences.push(sentence);
  }
  while (sentences.length > MAX_SENTENCES)
    sentences = sentences.flatMap((sentence, index) =>
      index % 2 ? [] : [[sentence, sentences[index + 1]].filter(Boolean).join(" ")],
    );
  return sentences;
}
