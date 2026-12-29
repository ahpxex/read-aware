/** What each language's pictures show: a famous work of that language on every screen, no two set alike. */
export interface Page {
  /** A book of books.ts, or one of the App Store pictures' (`shelf:<name>`). */
  book: string;
  /** The label its place has in the contents, when it is not where the book opens. */
  at?: string;
  font: string;
  /** Pixels: the pictures are drawn small, so the text is large. */
  size: number;
  line?: number;
  /** Outer side margin, % of the reader's width. */
  margin?: number;
  /** How far paragraphs are set in, em: the book's own when left out. */
  indent?: number;
  /** Sentences before the one in focus, when it is not the title alone. */
  skip?: number;
}
export interface Scenes {
  /** The app's language, and the system's. */
  app: string;
  system: string;
  /** The hero: a page set as only that work is, and a poem. */
  tablet: Page;
  phone: Page;
  /** One sentence at a time, and the words of that sentence. */
  reader: Page;
  /** The same page on two devices, with the same sentence highlighted: the paragraph's opening, and the sentence. */
  sync: { page: Page; phone: Partial<Page>; paragraph: string; sentence: string };
  /** What the librarian is asked. */
  question: string;
}

const KAI = "curated:lxgw";
/** The one of Apple's serif faces with Han characters that iOS brings along; its marks stand right in columns. */
const MINCHO = "system:Hiragino Mincho ProN";
const LITERATA = "curated:literata";
const BASKERVILLE = "system:Baskerville";
const PALATINO = "system:Palatino";
const HOEFLER = "system:Hoefler Text";
const DIDOT = "system:Didot";
/** What is on a Mac only. */
const SONGTI = "system:Songti SC";

/** A page of prose as both devices of the sync picture show it. */
const both = (book: string, paragraph: string, sentence: string, font = LITERATA, size = 25): Scenes["sync"] => ({
  ...{ page: { book, font, size, line: 1.65, margin: 11 }, phone: { size: 20, margin: 7 }, paragraph, sentence },
});

export const SCENES: Record<string, Scenes> = {
  "zh-Hans": {
    ...{ app: "zh-Hans", system: "zh-CN" },
    tablet: { book: "chibi", font: MINCHO, size: 30, line: 1.9, margin: 8 },
    phone: { book: "yuexia", font: KAI, size: 24, line: 1.5, margin: 8 },
    reader: { book: "quotes-zh-Hans", font: SONGTI, size: 21, line: 1.8, margin: 14, skip: 0 },
    sync: both(
      "nahan-zh-Hans",
      "我在年青时候",
      "我在年青时候也曾经做过许多梦，后来大半忘却了，但自己也并不以为可惜。",
      KAI,
      27,
    ),
    question: "我书架上的这些书，有没有一条贯穿的线索？用一小段话说说。",
  },
  "zh-Hant": {
    ...{ app: "zh-Hant", system: "zh-TW" },
    tablet: { book: "honglou", font: MINCHO, size: 29, line: 1.85, margin: 8 },
    phone: { book: "shengshengman", font: KAI, size: 23, line: 1.55, margin: 8 },
    reader: { book: "quotes-zh-Hant", font: "system:Songti TC", size: 21, line: 1.8, margin: 14, skip: 0 },
    sync: both(
      "nahan-zh-Hant",
      "我在年青時候",
      "我在年青時候也曾經做過許多夢，後來大半忘卻了，但自己也並不以為可惜。",
      KAI,
      27,
    ),
    question: "我書架上的這些書，有沒有一條貫穿的線索？用一小段話說說。",
  },
  ja: {
    ...{ app: "ja", system: "ja-JP" },
    tablet: { book: "neko", font: MINCHO, size: 27, line: 2, margin: 8 },
    phone: { book: "ame", font: KAI, size: 27, line: 1.5, margin: 7 },
    reader: { book: "quotes-ja", font: MINCHO, size: 20, line: 1.85, margin: 14, skip: 0 },
    sync: {
      ...both("kokoro", "はその人を常に", "はその人を常に先生と呼んでいた。", MINCHO, 27),
      ...{ page: { book: "kokoro", font: MINCHO, size: 27, line: 2, margin: 8 }, phone: { size: 21, line: 2 } },
    },
    question: "この本棚の本に、共通して流れているものは何？　短い段落でお願い。",
  },
  ko: {
    ...{ app: "ko", system: "ko-KR" },
    tablet: { book: "ogamdo", font: "system:Apple SD Gothic Neo", size: 36, line: 1.75, margin: 8 },
    phone: { book: "seosi", font: "system:serif", size: 22, line: 1.85, margin: 8 },
    reader: { book: "nalgae", font: "system:AppleMyungjo", size: 20, line: 1.8, margin: 14 },
    sync: both(
      "memil",
      "여름장이란",
      "여름장이란 애시당초에 글러서, 해는 아직 중천에 있건만 장판은 벌써 쓸쓸하고 더운 햇발이 벌여놓은 전 휘장 밑으로 등줄기를 훅훅 볶는다.",
      "system:Apple SD Gothic Neo",
      24,
    ),
    question: "내 책장에 있는 책들을 관통하는 게 뭘까? 짧은 한 단락으로 말해 줘.",
  },
  en: {
    ...{ app: "en", system: "en-US" },
    tablet: { book: "alice", font: BASKERVILLE, size: 24, line: 1.4, margin: 11 },
    phone: { book: "chibi", font: "system:serif", size: 22, line: 1.8, margin: 7 },
    reader: { book: "ulysses", font: LITERATA, size: 20, margin: 14, indent: 0 },
    sync: both(
      "pride",
      "It is a truth universally",
      "It is a truth universally acknowledged, that a single man in possession of a good fortune must be in want of a wife.",
    ),
    question: "What runs through the books I keep? A short paragraph, please.",
  },
  fr: {
    ...{ app: "fr", system: "fr-FR" },
    tablet: { book: "cigale", font: DIDOT, size: 23, line: 1.4, margin: 9 },
    phone: { book: "automne", font: LITERATA, size: 21, line: 1.5, margin: 9 },
    reader: { book: "swann", font: LITERATA, size: 20, margin: 14 },
    sync: both(
      "bovary",
      "Nous étions à l’Étude",
      "Nous étions à l’Étude, quand le Proviseur entra, suivi d’un nouveau habillé en bourgeois et d’un garçon de classe qui portait un grand pupitre.",
    ),
    question: "Qu’est-ce qui relie les livres que je garde ? Un court paragraphe, s’il te plaît.",
  },
  de: {
    ...{ app: "de", system: "de-DE" },
    tablet: { book: "max", font: PALATINO, size: 24, line: 1.4, margin: 9 },
    phone: { book: "gipfel", font: LITERATA, size: 21, line: 1.9, margin: 9 },
    reader: { book: "verwandlung", font: LITERATA, size: 20, margin: 14 },
    sync: both("werther", "Wie froh bin ich", "Wie froh bin ich, daß ich weg bin!"),
    question: "Was verbindet die Bücher in meinem Regal? Ein kurzer Absatz, bitte.",
  },
  es: {
    ...{ app: "es", system: "es-ES" },
    tablet: { book: "quijote", font: HOEFLER, size: 23, line: 1.45, margin: 9 },
    phone: { book: "golondrinas", font: LITERATA, size: 16, line: 1.75, margin: 7 },
    reader: { book: "quotes-es", font: LITERATA, size: 20, margin: 14, skip: 0 },
    sync: both("regenta", "La heroica ciudad", "La heroica ciudad dormía la siesta."),
    question: "¿Qué tienen en común los libros que guardo? Un párrafo corto, por favor.",
  },
  it: {
    ...{ app: "it", system: "it-IT" },
    tablet: { book: "dante", font: BASKERVILLE, size: 24, line: 1.4, margin: 9 },
    phone: { book: "infinito", font: LITERATA, size: 16, line: 1.85, margin: 6 },
    reader: { book: "mattia", font: LITERATA, size: 20, margin: 14 },
    sync: both(
      "promessi",
      "Quel ramo del lago",
      "Quel ramo del lago di Como, che volge a mezzogiorno, tra due catene non interrotte di monti, tutte a seni e a golfi",
    ),
    question: "Che cosa lega i libri che tengo sullo scaffale? Un paragrafo breve, per favore.",
  },
  "pt-BR": {
    ...{ app: "pt-BR", system: "pt-BR" },
    tablet: { book: "dialogo", font: BASKERVILLE, size: 25, line: 1.4, margin: 9 },
    phone: { book: "exilio", font: LITERATA, size: 19, margin: 7 },
    reader: { book: "cubas", font: LITERATA, size: 20, margin: 14 },
    sync: both(
      "casmurro",
      "Uma noite destas",
      "Uma noite destas, vindo da cidade para o Engenho Novo, encontrei no trem da Central um rapaz aqui do bairro, que eu conheço de vista e de chapéu.",
    ),
    question: "O que une os livros que eu guardo? Um parágrafo curto, por favor.",
  },
  ru: {
    ...{ app: "ru", system: "ru-RU" },
    tablet: { book: "saltan", font: "system:Georgia", size: 24, line: 1.45, margin: 9 },
    phone: { book: "mgnovenie", font: LITERATA, size: 18, margin: 7 },
    reader: { book: "podpolye", font: LITERATA, size: 20, margin: 14, indent: 0 },
    sync: {
      ...both(
        "anna",
        "Все счастливые семьи",
        "Все счастливые семьи похожи друг на друга, каждая несчастливая семья несчастлива по-своему.",
      ),
      page: { book: "anna", font: LITERATA, size: 25, line: 1.65, margin: 11, indent: 0 },
    },
    question: "Что объединяет книги на моей полке? Коротко, одним абзацем.",
  },
};
