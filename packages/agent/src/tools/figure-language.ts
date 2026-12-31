/**
 * A figure is written in the reader's language, like the reply around it. The
 * model copies the book's words into labels now and then, so a figure whose
 * labels stand in the other script than the reader's question is sent back
 * once. Once, because the reader may have asked for exactly that.
 */
import type { FigureInput } from "./figure-input";

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
/** About what one Chinese character says, so that a long title quoted in a short question does not outweigh it. */
const LETTERS_PER_CHARACTER = 4;

/** Which of the two scripts most of a text is in; undefined for numbers and signs. */
function scriptOf(text: string): "cjk" | "letters" | undefined {
  const cjk = text.match(CJK)?.length ?? 0;
  const letters = (text.match(/\p{L}/gu)?.length ?? 0) - cjk;
  if (!cjk && !letters) return undefined;
  return cjk * LETTERS_PER_CHARACTER >= letters ? "cjk" : "letters";
}

/** Labels in another script than the reader's question. People and books keep their names, so figures of those are left alone. */
export function labelsInAnotherScript(input: FigureInput, question: string | undefined): string[] {
  if (!question || input.kind === "relations" || input.kind === "bars" || input.kind === "trend") return [];
  const reader = scriptOf(question);
  if (!reader) return [];
  const labels = (input.items ?? []).flatMap((item) => (item.text ? [item.text] : []));
  const other = labels.filter((label) => {
    const script = scriptOf(label);
    return script !== undefined && script !== reader;
  });
  return other.length * 2 > labels.length ? other : [];
}
