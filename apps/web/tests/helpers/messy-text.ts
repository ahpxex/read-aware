/**
 * The writing in the made-up books: paragraphs of a few words over and over,
 * each opened and ended by a mark of its own, so that a test can say which of
 * them a reader came across.
 */
export const WORDS = {
  latin: "the river ran on past the mill and nobody on the bank spoke for a while".split(" "),
  han: "这是一本中文书我们在阅读时使用自己喜欢的字体".split(""),
  arabic: "هذا كتاب عربي نقرأ به الخط الذي نحب".split(" "),
  cyrillic: "река текла мимо старой мельницы и никто на берегу долго не говорил ни слова".split(" "),
  kana: "これは日本語の本です私たちは好きな字で読みます".split(""),
  hangul: "이것은 우리가 좋아하는 글자로 읽는 한국어 책입니다".split(" "),
  /** Traditional characters, as Big5 has them. */
  hant: "這是一本繁體中文書我們在閱讀時使用自己喜歡的字體".split(""),
  /** With letters no English text has. */
  accented: "été déjà façon où l’élève naïve près du château là-bas garçon forêt".split(" "),
} as const;
export type Script = keyof typeof WORDS;

/** Each paragraph opens and ends with a mark of its own, so a test can look for it. */
export const markOf = (chapter: number, paragraph: number, end: "a" | "z" = "a") => `c${chapter}p${paragraph}${end}`;

export function paragraphText(
  chapter: number,
  paragraph: number,
  { script, length }: { script: Script; length: number },
): string {
  const words = WORDS[script];
  const space = ["han", "kana", "hant"].includes(script) ? "" : " ";
  let text = "";
  for (let at = paragraph; text.length < length; at++) text += words[at % words.length]! + space;
  return `${markOf(chapter, paragraph)} ${text.trim()} ${markOf(chapter, paragraph, "z")}`;
}

/** Words every chapter of the book opens with: the marks are the same in any encoding, and these are not. */
export const openingOf = ({ script }: PlainText): string =>
  WORDS[script].slice(0, 3).join(["han", "kana", "hant"].includes(script) ? "" : " ");

/** A book as its text alone: so many chapters of so many paragraphs of about so many letters. */
export type PlainText = {
  chapters: number;
  paragraphs: number;
  length: number;
  script: Script;
  /** What the book calls itself, where its format has a place for it. */
  title?: string;
};

export const PLAIN_TEXT: PlainText = { chapters: 4, paragraphs: 5, length: 320, script: "latin" };

const upTo = (count: number) => Array.from({ length: count }, (_, at) => at);

/** Its chapters, each a list of paragraphs. */
export const chaptersOf = (text: PlainText): string[][] =>
  upTo(text.chapters).map((chapter) => upTo(text.paragraphs).map((at) => paragraphText(chapter, at, text)));

/** Every mark in it, but for those of the paragraphs left `out` (`[chapter, paragraph]`; a chapter alone, `[chapter]`). */
export const marksOf = (text: PlainText, out: ReadonlyArray<readonly [number, number?]> = []): string[] =>
  upTo(text.chapters).flatMap((chapter) =>
    upTo(text.paragraphs).flatMap((at) =>
      out.some(([c, p]) => c === chapter && (p === undefined || p === at))
        ? []
        : [markOf(chapter, at), markOf(chapter, at, "z")],
    ),
  );
