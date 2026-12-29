/** The books made for the pictures: famous texts in the public domain, and one book of short quotations per language that needs it. */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { type Book, epub, escape, strFromU8, unzipSync } from "./epub";
import { aozora, art, lines, parse, shelf, stanzas, wikisource, work } from "./sources";

/** A Chinese poem with a line for every clause: a phone is as narrow as a scroll. */
const clauses = (page: string, words: string) =>
  stanzas(lines(opening(wikisource(page), words))).map((stanza) =>
    stanza.flatMap((line) => line.split(/(?<=[，。？！])/)),
  );
const verse = (text: readonly string[], as = "stanza") =>
  `<p class="${as}">${text.map((line) => escape(line)).join("<br/>")}</p>`;
const prose = (paragraphs: readonly string[]) => paragraphs.map((text) => `<p>${escape(text)}</p>`).join("\n");
const paragraphs = (page: Element) =>
  [...page.querySelectorAll("p")].map((paragraph) => lines(paragraph).join("")).filter(Boolean);

/** The paragraph of a page that opens with these words. */
function opening(page: Element, words: string): Element {
  const found = [...page.querySelectorAll('p, [role="paragraph"]')].find((p) =>
    p.textContent!.trim().startsWith(words),
  );
  if (!found) throw new Error(`No paragraph opens with “${words}”`);
  return found;
}

/** Vertical prose: a title that stands apart, then columns indented as the language does. */
const COLUMNS = `
h1 { font-size: 1.5em; font-weight: 600; line-height: 1.6; margin: 0 0 0 .4em; padding-block-start: 0; }
.author { margin: 0 0 0 2em; text-align: end; text-indent: 0; font-size: .9em; }
p { margin: 0; text-align: justify; }
rt { font-size: .5em; }
`;
/** A poem in the middle of its page. */
const POEM = `
body { text-align: center; }
h1 { font-size: 1.45em; font-weight: 600; line-height: 1.5; margin: .9em 0 .4em; }
.author { margin: 0 0 2.4em; font-size: .85em; }
.stanza { margin: 0 0 1.5em; text-indent: 0; }
`;
/** A poem whose lines start together. */
const LEFT_POEM = `
h1 { font-size: 1.4em; font-weight: 600; line-height: 1.35; margin: 1.4em 0 .4em; text-align: left; }
.author { margin: 0 0 1.8em; font-size: .85em; font-style: italic; }
.stanza { margin: 0 0 1.2em; text-indent: 0; text-align: left; hyphens: none; }
`;
const heading = (title: string, author: string) => `<h1>${title}</h1><p class="author">${author}</p>`;

function poem(title: string, author: string, language: string, text: string[][], css = POEM, name = title): Book {
  return {
    ...{ title: name, author, language, css },
    chapters: [{ title, body: heading(escape(title), escape(author)) + text.map((stanza) => verse(stanza)).join("") }],
  };
}

/** What another book's text says from `start` to `end`, readings and line breaks left out. */
function passage(file: string, start: string, end: string): string {
  const inside = unzipSync(readFileSync(file));
  for (const [name, bytes] of Object.entries(inside)) {
    if (!name.endsWith("html")) continue;
    const text = strFromU8(bytes)
      .replace(/<rt>.*?<\/rt>/g, "")
      .replace(/<[^>]+>/g, "")
      .replace(/\s+/g, " ");
    const from = text.indexOf(start);
    const to = from < 0 ? -1 : text.indexOf(end, from);
    if (to >= 0) return text.slice(from, to + end.length);
  }
  throw new Error(`${file} does not say “${start}… ${end}”`);
}

/** The quotation Settings → Reading previews the reader's typography with, and where it is from. */
function preview(locale: string): [string[], string] {
  const file = join(import.meta.dir, `../../../apps/web/src/i18n/locales/${locale}/settings.json`);
  const find = (value: unknown): Record<string, string> | undefined => {
    if (!value || typeof value !== "object") return undefined;
    if ("previewText" in value) return value as Record<string, string>;
    return Object.values(value).map(find).find(Boolean);
  };
  const said = find(JSON.parse(readFileSync(file, "utf8")));
  if (!said) throw new Error(`${file} has no preview`);
  return [[said.previewText!, said.previewTextSecondary!], said.previewSource!.replace(/ · (?=[《『])/, "")];
}

/**
 * A reader's own book of passages copied out of others, each with its source.
 * Settings previews four languages with books still in copyright: here too they
 * are quoted, in the very words the app shows, and never reproduced.
 */
function commonplace(
  title: string,
  author: string,
  language: string,
  passages: [text: string[], source: string][],
): Book {
  return {
    ...{ title, author, language },
    css: "p { text-indent: 0; } .source { text-align: right; font-size: .88em; } .passage { margin: 0 0 3em; }",
    chapters: [
      {
        title,
        body: passages
          .map(([text, source]) => `<div class="passage">${prose(text)}<p class="source">${escape(source)}</p></div>`)
          .join("\n"),
      },
    ],
  };
}

/** A poem from its opening words on: without the numbers of its lines, and with what a page break of the edition parted. */
const verses = (page: string, words: string, end?: string) => {
  const source = wikisource(page);
  const poem = opening(source, words).parentElement as Element;
  const parts = poem.matches("div") && poem.querySelectorAll("p").length === 1 ? [poem, ...siblings(poem)] : [poem];
  const all = stanzas(parts.flatMap((part) => [...lines(part), ""]).map((line) => line.replace(/^\d+\s*/, "")));
  const from = all.findIndex((stanza) => stanza.some((line) => line.startsWith(words)));
  const text = all.slice(from);
  text[0] = text[0]!.slice(text[0]!.findIndex((line) => line.startsWith(words)));
  const last = end ? text.findIndex((stanza) => stanza.at(-1)!.endsWith(end)) : text.length - 1;
  if (last < 0) throw new Error(`${page} has no stanza that ends with “${end}”`);
  return text.slice(0, last + 1);
};
function siblings(element: Element): Element[] {
  const out: Element[] = [];
  for (let next = element.nextElementSibling; next; next = next.nextElementSibling)
    if (next.matches("div") && next.querySelector("p br")) out.push(next);
  return out;
}

/** Old spellings the first editions had, and today's. */
const RIMAS: [RegExp, string][] = [
  [/(^| )á (?=\p{L})/gu, "$1a "],
  [/\.\.\./g, "…"],
  [/aquéllas/g, "aquellas"],
  [/aun más/g, "aún más"],
  [/^Así no te/g, "¡Así no te"],
];
const PALMEIRAS: [RegExp, string][] = [
  ...([
    [/gorgeião/g, "gorjeiam"],
    [/céo tem/g, "céu tem"],
    [/estrellas/g, "estrelas"],
    [/varzeas tem/g, "várzeas têm"],
  ] as [RegExp, string][]),
  ...([
    [/bosques tem/g, "bosques têm"],
    [/scismar/g, "cismar"],
    [/sósinho/g, "sozinho"],
    [/taes/g, "tais"],
  ] as [RegExp, string][]),
  ...([
    [/permitta/g, "permita"],
    [/desfructe/g, "desfrute"],
    [/ á noite/g, " à noite"],
    [/Deos/g, "Deus"],
  ] as [RegExp, string][]),
];
const word = ([old, now]: [string, string]): [RegExp, string] => [new RegExp(`(?<!\\p{L})${old}(?!\\p{L})`, "gu"), now];
const MACHADO: [RegExp, string][] = [
  ...(
    [
      ["memorias", "memórias"],
      ["principio", "princípio"],
      ["logar", "lugar"],
      ["Supposto", "Suposto"],
      ["adoptar", "adotar"],
      ["differente", "diferente"],
      ["methodo", "método"],
      ["escripto", "escrito"],
      ["Moysés", "Moisés"],
      ["tambem", "também"],
      ["poz", "pôs"],
      ["differença", "diferença"],
      ["mez", "mês"],
      ["bella", "bela"],
      ["chacara", "chácara"],
      ["Catumby", "Catumbi"],
      ["annos", "anos"],
      ["prosperos", "prósperos"],
      ["possuia", "possuía"],
      ["tresentos", "trezentos"],
      ["cemiterio", "cemitério"],
      ["annuncios", "anúncios"],
      ["Accresce", "Acresce"],
      ["miuda", "miúda"],
      ["daquelles", "daqueles"],
      ["fieis", "fiéis"],
      ["ultima", "última"],
      ["idéa", "ideia"],
      ["commigo", "comigo"],
      ["irreparavel", "irreparável"],
      ["bellos", "belos"],
      ["chapéo", "chapéu"],
      ["Comprimentou", "Cumprimentou"],
      ["póde", "pode"],
      ["Succedeu", "Sucedeu"],
      ["cançado", "cansado"],
      ["tres", "três"],
      ["elle", "ele"],
      ["elles", "eles"],
      ["mettesse", "metesse"],
      ["accordando", "acordando"],
      ["visinhos", "vizinhos"],
      ["habitos", "hábitos"],
      ["anecdota", "anedota"],
      ["Petropolis", "Petrópolis"],
      ["Rhenania", "Renânia"],
      ["vae", "vai"],
      ["theatro", "teatro"],
      ["gottejante", "gotejante"],
      ["crepe", "crepe"],
      ["aquelle", "aquele"],
      ["aquellas", "aquelas"],
      ["soluços", "soluços"],
    ] as [string, string][]
  ).map(word),
  ...([
    [/ ás /g, " às "],
    [/ á /g, " à "],
    [/sexta feira/g, "sexta-feira"],
    [/tiral-os/g, "tirá-los"],
    [/:—«/g, ": “"],
    [/»—«/g, "” — “"],
    [/«/g, "“"],
    [/»/g, "”"],
  ] as [RegExp, string][]),
];
const today = (text: string[][], spellings: [RegExp, string][]) =>
  text.map((stanza) => stanza.map((line) => spellings.reduce((said, [old, now]) => said.replace(old, now), line)));

const novel = (title: string, author: string, language: string, text: string[]): Book => ({
  ...{ title, author, language },
  css: "p { text-indent: 1em; } h1 { font-size: 1.4em; }",
  chapters: [{ title, body: `<h1>${escape(title)}</h1>${prose(text)}` }],
});

/** The document of a book with these words, as it is written. */
function rawPage(file: string, words: string): string {
  const pages = Object.entries(unzipSync(readFileSync(file))).filter(([name]) => name.endsWith("html"));
  const page = pages.map(([, bytes]) => strFromU8(bytes)).find((text) => text.includes(words));
  if (!page) throw new Error(`${file} does not say “${words}”`);
  return page;
}

/** The document of a book that says these words. */
function document(file: string, words: string): Element {
  const pages = Object.entries(unzipSync(readFileSync(file))).filter(([name]) => name.endsWith("html"));
  const page = pages.map(([, bytes]) => strFromU8(bytes).replace(/\s+/g, " ")).find((text) => text.includes(words));
  if (!page) throw new Error(`${file} does not say “${words}”`);
  return parse(page);
}

/** The start of a novel, or of the page a famous sentence of it stands on. */
function excerpt(
  ...[title, author, language, file, words, chapter, count, spellings = []]: [
    ...[title: string, author: string, language: string, file: string | Element, words: string],
    ...[chapter: string, count: number, spellings?: [RegExp, string][]],
  ]
): Book {
  const page = typeof file === "string" ? document(file, words) : file;
  const all = [...page.querySelectorAll("p")].map((p) => lines(p).filter(Boolean).join(" ")).filter(Boolean);
  const from = all.findIndex((text) => text.includes(words));
  // A drop cap or a dash the edition set apart may stand before the words.
  const text = today(
    [
      all
        .slice(from)
        .filter((line) => !/^“He came down to see|^\[Copyright/.test(line))
        .slice(0, count),
    ],
    [
      ...spellings,
      // What the edition set as a drop cap, straight, or without its spaces.
      ...(language === "fr" ? [[/(?<=[\p{L}»])\s?([;:!?])/gu, "\u202f$1"] as [RegExp, string]] : []),
      ...(
        [
          [/^IT is/, "It is"],
          [/(?<=\p{L})'/gu, "’"],
          [/« ?/g, "«\u202f"],
          [/ ?»/g, "\u202f»"],
        ] as [RegExp, string][]
      ).slice(0, language === "fr" ? 4 : 2),
    ],
  )[0]!;
  return {
    ...{ title, author, language },
    css: `h1 { font-size: 1.35em; font-weight: 600; text-align: center; margin: 1em 0 1.1em; } p { text-indent: ${language.startsWith("zh") ? 2 : 1.2}em; margin: 0; }`,
    chapters: [{ title: chapter, body: `<h1>${escape(chapter)}</h1>${prose(text)}` }],
  };
}

const image = (name: string) => {
  const found = art(name);
  if (!found) throw new Error(`No picture art/${name}`);
  return found;
};

/** A chapter of a novel under its engraving. */
function illustrated(
  ...[picture, title, author, language, file, chapter, subject, words, count]: [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    number,
  ]
): Book {
  const { name, bytes } = image(picture);
  const all = [...document(file, words).querySelectorAll("p")].map((p) => lines(p).join(""));
  const from = all.findIndex((text) => text.startsWith(words));
  return {
    ...{ title, author, language },
    css: "h1 { text-align: center; font-size: 1.4em; } h1 small { display: block; font-size: .62em; font-weight: 400; font-style: italic; } p { text-indent: 1.2em; }",
    images: { [name]: bytes },
    chapters: [
      {
        title: chapter,
        body: `<h1>${chapter}<small>${subject}</small></h1><figure><img src="${name}" alt=""/></figure>${prose(all.slice(from, from + count))}`,
      },
    ],
  };
}

/** Paragraphs of Aozora's text from its first heading on, with their readings. */
function aozoraProse(name: string, after: string, count: number): string[] {
  const [, html] = aozora(name).innerHTML.split(after);
  const body = html!
    .slice(html!.indexOf("</div>") + 6)
    .replace(/<rp>[^<]*<\/rp>/g, "")
    .replace(/<\/?rb>/g, "")
    .split(/<br\s*\/?>/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter((line) => line.replace(/[\s\u3000]/g, ""))
    .slice(0, count)
    .map((line) => `<p>${line.replace(/^\u3000/, "")}</p>`);
  // Only readings may be left of Aozora's own markup: nothing goes missing unseen.
  const unknown = body.join("").match(/<(?!\/?(p|em|ruby|rt)\b)[^>]*>/);
  if (unknown) throw new Error(`${name}: unknown markup ${unknown[0]}`);
  return body;
}

const vertical = (
  title: string,
  author: string,
  chapter: string,
  body: string[],
  head = `<h1>${chapter}</h1>`,
): Book => ({
  ...{ title, author, language: "ja", vertical: true },
  css: `${COLUMNS} p { text-indent: 1em; } em { font-style: normal; text-emphasis: filled sesame; }`,
  chapters: [{ title: chapter, body: head + body.join("\n") }],
});

const BOOKS: Record<string, () => Book> = {
  chibi() {
    const text = paragraphs(wikisource("chibi")).slice(0, 6);
    return {
      ...{ title: "前赤壁賦", author: "蘇軾", language: "zh-Hant", vertical: true },
      css: `${COLUMNS} p { text-indent: 2em; }`,
      chapters: [{ title: "前赤壁賦", body: heading("前赤壁賦", "蘇軾") + prose(text) }],
    };
  },
  yuexia: () => poem("月下独酌", "李白", "zh-Hans", clauses("yuexia", "花间"), POEM, "李白诗选"),
  shengshengman: () => poem("聲聲慢", "李清照", "zh-Hant", clauses("shengshengman", "尋尋"), POEM, "漱玉詞"),
  neko: () =>
    vertical(
      "吾輩は猫である",
      "夏目漱石",
      "一",
      aozoraProse("789_14547", '<div class="jisage_8"', 8),
      `${heading("吾輩は猫である", "夏目漱石")}<h2>一</h2>`,
    ),
  kokoro: () => vertical("こころ", "夏目漱石", "上　先生と私", aozoraProse("773_14560", '<div class="jisage_5"', 5)),
  ame() {
    const page = aozora("45630_23908");
    // The one character Aozora shows as a picture; printed editions have 蔭.
    for (const picture of page.querySelectorAll("img.gaiji")) picture.replaceWith("蔭");
    for (const note of page.querySelectorAll(".notes")) note.remove();
    const [text] = stanzas(lines(page));
    return {
      ...{ title: "雨ニモマケズ", author: "宮沢賢治", language: "ja", vertical: true },
      css: `${COLUMNS} h1 { font-size: 1.3em; margin: 0; } .author { margin: 0 0 0 .8em; } .stanza { margin: 2em .4em 0 0; }`,
      chapters: [{ title: "雨ニモマケズ", body: heading("雨ニモマケズ", "宮沢賢治") + verse(text!) }],
    };
  },
  ogamdo() {
    return {
      ...{ title: "烏瞰圖", author: "李箱", language: "ko", vertical: true },
      css: `${COLUMNS} .stanza { margin: 0 .8em 0 0; text-align: start; } h1, h2 { margin: 0; }`,
      chapters: [
        {
          title: "詩第一號",
          body:
            heading("烏瞰圖", "李箱") +
            `<h2>詩第一號</h2>` +
            stanzas(lines(opening(wikisource("ogamdo"), "十三人")))
              .map((stanza) => verse(stanza))
              .join(""),
        },
      ],
    };
  },
  seosi: () =>
    poem("서시", "윤동주", "ko", stanzas(lines(opening(wikisource("seosi"), "죽는"))), POEM, "하늘과 바람과 별과 시"),
  memil: () => novel("메밀꽃 필 무렵", "이효석", "ko", paragraphs(wikisource("memil"))),
  nalgae: () => novel("날개", "이상", "ko", paragraphs(wikisource("nalgae"))),
  honglou() {
    const [, body] = /<body>([\s\S]*)<\/body>/.exec(
      strFromU8(unzipSync(readFileSync(shelf("zh-hant-hong")))["O/c0.xhtml"]!),
    )!;
    const heads = /<h2>([^<]*)<small>(.*?)<br\/>(.*?)<\/small><\/h2>/.exec(body!)!;
    return {
      ...{ title: "紅樓夢", author: "曹雪芹", language: "zh-Hant", vertical: true },
      css: `${COLUMNS} p { text-indent: 2em; } h1 small { display: block; font-size: .72em; font-weight: 500; margin: 0 .5em 0 0; }`,
      chapters: [
        {
          title: heads[1]!,
          body: `<h1>${heads[1]}<small>${heads[2]}<br/>\u3000\u3000${heads[3]}</small></h1>${body!.slice(body!.indexOf("</h2>") + 5)}`,
        },
      ],
    };
  },
  albatros: () =>
    poem("L’Albatros", "Charles Baudelaire", "fr", verses("albatros", "Souvent"), LEFT_POEM, "Les Fleurs du mal"),
  erlkoenig: () =>
    poem("Erlkönig", "Johann Wolfgang von Goethe", "de", verses("erlkoenig", "Wer reitet"), LEFT_POEM, "Balladen"),
  /** Verlaine's short verses, each third one set in. */
  automne() {
    const text = [...wikisource("automne").querySelectorAll(".poem p")].flatMap((p) => stanzas(lines(p))).flat();
    const said = text.map((line) => line.replace(/\ufeff/g, "").replace(/ ;/g, "\u202f;"));
    const body = [0, 6, 12].map((from) =>
      said
        .slice(from, from + 6)
        .map((line, index) => (index % 3 === 2 ? `<span class="in">${escape(line)}</span>` : escape(line))),
    );
    return {
      ...{
        title: "Poèmes saturniens",
        author: "Paul Verlaine",
        language: "fr",
        css: `${LEFT_POEM} .in { margin-left: 1.4em; }`,
      },
      chapters: [
        {
          title: "Chanson d’automne",
          body: `${heading("Chanson d’automne", "Paul Verlaine")}${body.map((stanza) => `<p class="stanza">${stanza.join("<br/>")}</p>`).join("")}`,
        },
      ],
    };
  },
  gipfel() {
    const all = wikisource("gipfel")
      .textContent!.split("\n")
      .map((line) => line.replace(/^\s*5\s+/, "").trim());
    const from = all.indexOf("Ueber allen Gipfeln");
    const verses = all.slice(from).filter(Boolean).slice(0, 8);
    return poem(
      "Ein Gleiches",
      "Johann Wolfgang von Goethe",
      "de",
      today([verses], [[/^Ueber/, "Über"]]),
      LEFT_POEM,
      "Gedichte",
    );
  },
  golondrinas: () =>
    poem("Rima LIII", "Gustavo Adolfo Bécquer", "es", today(verses("rima53", "Volverán"), RIMAS), LEFT_POEM, "Rimas"),
  infinito: () => poem("L’infinito", "Giacomo Leopardi", "it", verses("infinito", "Sempre caro"), LEFT_POEM, "Canti"),
  mgnovenie: () =>
    poem("К ***", "Александр Пушкин", "ru", verses("mgnovenie", "Я помню", "любовь."), LEFT_POEM, "Лирика"),
  exilio: () =>
    poem(
      "Canção do Exílio",
      "Gonçalves Dias",
      "pt",
      today(verses("exilio", "Minha terra"), PALMEIRAS),
      LEFT_POEM,
      "Primeiros Cantos",
    ),
  saltan() {
    const text = verses("saltan", "Три девицы").slice(0, 8);
    const picture = image("saltan");
    return {
      ...{ title: "Сказка о царе Салтане", author: "Александр Пушкин", language: "ru" },
      css: `${LEFT_POEM} .stanza { margin-left: 22%; }`,
      images: { [picture.name]: picture.bytes },
      chapters: [
        {
          title: "Сказка о царе Салтане",
          body: `<figure><img src="${picture.name}" alt=""/></figure>${text.map((stanza) => verse(stanza)).join("")}`,
        },
      ],
    };
  },
  cigale() {
    const source = wikisource("cigale1874");
    const [first, second] = [...source.querySelectorAll(".poem p")];
    const text = [...stanzas(lines(first!)), ...stanzas(lines(second!))].flat();
    const picture = image("cigale");
    // La Fontaine's one short line stands in from the others.
    const body = text
      .map((line) => escape(line.replace(/\[\d+\]|\ufeff/g, "").trim()))
      .map((line) => (line.startsWith("Tout l’été") ? `<span class="in">${line}</span>` : line));
    return {
      ...{ title: "Fables", author: "Jean de La Fontaine", language: "fr" },
      css: `${LEFT_POEM} h1 { text-align: center; } figure { margin: 0 0 1em; } .stanza { margin-left: 24%; } .in { margin-left: 3em; }`,
      images: { [picture.name]: picture.bytes },
      chapters: [
        {
          title: "La Cigale et la Fourmi",
          body: `<h1>La Cigale et la Fourmi</h1><figure><img src="${picture.name}" alt=""/></figure><p class="stanza">${body.join("<br/>")}</p>`,
        },
      ],
    };
  },
  /** The mouse's tale in the shape of its tail, as Carroll had it set. */
  alice() {
    const page = document(work("gutenberg", "g11.epub"), "Fury said to a");
    const tail = rawPage(work("gutenberg", "g11.epub"), "Fury said to a").match(/<pre>([\s\S]*?)<\/pre>/)![1]!;
    const all = [...page.querySelectorAll("p")].map((p) => lines(p).join(" "));
    const from = all.findIndex((text) => text.startsWith("“Mine is a long"));
    const rows = tail.split("\n").filter((row) => row.trim());
    const body = rows.map(
      (row, index) =>
        `<span style="margin-left:${(row.length - row.trimStart().length) * 0.42}em;font-size:${(1.02 - (index / rows.length) * 0.6).toFixed(3)}em">${row.trim()}</span>`,
    );
    return {
      ...{ title: "Alice’s Adventures in Wonderland", author: "Lewis Carroll", language: "en" },
      css: "p { text-indent: 1.4em; margin: 0; } .tail { margin: 1em 0 1em 26%; text-indent: 0; text-align: left; line-height: 1.16; } .tail span { display: block; }",
      chapters: [
        {
          title: "A Caucus-Race and a Long Tale",
          body: `${prose(all.slice(from, from + 2))}<div class="tail">${body.join("")}</div>${prose(all.slice(from + 2, from + 8))}`,
        },
      ],
    };
  },
  max() {
    const file = work("gutenberg", "g17161.epub");
    const inside = unzipSync(readFileSync(file));
    const page = document(file, "Mancher gibt sich viele");
    const images: Record<string, Uint8Array> = {};
    const body: string[] = [];
    let on = false;
    for (const block of page.querySelectorAll("h2, .centerleft, .figcl")) {
      if (block.textContent!.includes("Vorwort")) on = true;
      if (block.textContent!.includes("Zweiter Streich")) break;
      if (!on) continue;
      const picture = block.querySelector("img");
      if (picture) {
        const name = picture.getAttribute("src")!;
        images[name] = Object.entries(inside).find(([path]) => path.endsWith(name))![1];
        body.push(`<figure><img src="${name}" alt=""/></figure>`);
      } else if (block.matches("h2")) body.push(`<h1>${escape(block.textContent!.trim())}</h1>`);
      else body.push(verse(lines(block).filter(Boolean)));
    }
    return {
      ...{ title: "Max und Moritz", author: "Wilhelm Busch", language: "de", images },
      css: `${LEFT_POEM} h1 { text-align: center; } .stanza { margin-left: 22%; } figure { margin: .6em 0; text-align: center; }`,
      chapters: [{ title: "Max und Moritz", body: body.join("") }],
    };
  },
  /** A chapter that is nothing but punctuation: what lovers say. */
  dialogo() {
    const source = rawPage(work("gutenberg", "g54829.epub"), 'id="CAPITULO_LV"');
    const chapter = source.slice(source.indexOf('id="CAPITULO_LV"'), source.indexOf('id="CAPITULO_LVI"'));
    const said = [...chapter.matchAll(/<p>(BRAZ CUBAS|VIRGILIA)<\/p>|<pre[^>]*>([\s\S]*?)<\/pre>/g)].map(
      ([, name, dots]) =>
        name
          ? `<p class="name">${name.startsWith("B") ? "Brás Cubas" : "Virgília"}</p>`
          : dots!
              .split("\n")
              .filter((row) => row.trim())
              .map((row) => `<p class="dots">${row.trim().replace(/\s+/g, " \u2002")}</p>`)
              .join(""),
    );
    return {
      ...{ title: "Memórias póstumas de Brás Cubas", author: "Machado de Assis", language: "pt-BR" },
      css: "h1 { text-align: center; font-size: 1.35em; font-weight: 600; margin: .6em 0 1.4em; } h1 small { display: block; font-size: .6em; font-weight: 400; margin-bottom: .6em; } p { text-align: center; text-indent: 0; margin: 0; } .name { font-variant: small-caps; letter-spacing: .06em; margin-top: .8em; } .dots { font-size: 1.15em; line-height: 1.25; }",
      chapters: [
        {
          title: "Capítulo LV",
          body: `<h1><small>Capítulo LV</small>O velho diálogo de Adão e Eva</h1>${said.join("")}`,
        },
      ],
    };
  },
  quijote: () =>
    illustrated(
      "quijote",
      "Don Quijote de la Mancha",
      "Miguel de Cervantes",
      "es",
      shelf("g2000"),
      "Capítulo primero",
      "Que trata de la condición y ejercicio del famoso hidalgo don Quijote de la Mancha",
      "En un lugar de la Mancha",
      4,
    ),
  dante() {
    const picture = image("dante");
    const page = document(work("gutenberg", "g1012.epub"), "Nel mezzo del cammin");
    const from = [...page.querySelectorAll("p")].findIndex((p) => p.textContent!.trim().startsWith("Nel mezzo"));
    const tercets = [...page.querySelectorAll("p")].slice(from, from + 16).map((p) => lines(p).filter(Boolean));
    return {
      ...{ title: "La Divina Commedia", author: "Dante Alighieri", language: "it" },
      css: `${LEFT_POEM} h1 { text-align: center; } .stanza { margin-left: 24%; } .stanza + .stanza { margin-top: 0; }`,
      images: { [picture.name]: picture.bytes },
      chapters: [
        {
          title: "Inferno, Canto I",
          body: `<h1>Inferno<br/><small>Canto I</small></h1><figure><img src="${picture.name}" alt=""/></figure>${tercets.map((tercet) => verse(tercet)).join("")}`,
        },
      ],
    };
  },
  ulysses: () =>
    excerpt("Ulysses", "James Joyce", "en", work("gutenberg", "g4300.epub"), "History, Stephen said", "Nestor", 9),
  pride: () =>
    excerpt(
      "Pride and Prejudice",
      "Jane Austen",
      "en",
      shelf("1342"),
      "is a truth universally acknowledged",
      "Chapter I",
      12,
    ),
  swann: () =>
    excerpt(
      "Du côté de chez Swann",
      "Marcel Proust",
      "fr",
      shelf("g2650"),
      "Longtemps, je me suis couché",
      "Combray",
      3,
    ),
  bovary: () => excerpt("Madame Bovary", "Gustave Flaubert", "fr", shelf("g14155"), "Nous étions à l’Étude", "I", 8),
  verwandlung: () =>
    excerpt("Die Verwandlung", "Franz Kafka", "de", shelf("g22367"), "Gregor Samsa eines Morgens", "I.", 5),
  werther: () =>
    excerpt(
      "Die Leiden des jungen Werther",
      "Johann Wolfgang von Goethe",
      "de",
      work("gutenberg", "g2407.epub"),
      "Wie froh bin ich",
      "Am 4. Mai 1771",
      5,
    ),
  regenta: () =>
    excerpt("La Regenta", "Leopoldo Alas «Clarín»", "es", shelf("g17073"), "heroica ciudad dormía", "I", 4),
  mattia: () =>
    excerpt(
      "Il fu Mattia Pascal",
      "Luigi Pirandello",
      "it",
      wikisource("mattia"),
      "Una delle poche cose",
      "Premessa",
      9,
    ),
  promessi: () =>
    excerpt(
      "I promessi sposi",
      "Alessandro Manzoni",
      "it",
      work("gutenberg", "g45334.epub"),
      "Quel ramo del lago",
      "Capitolo primo",
      3,
    ),
  podpolye: () =>
    excerpt("Записки из подполья", "Фёдор Достоевский", "ru", wikisource("podpolye1"), "Я человек больной", "I", 3),
  anna: () => excerpt("Анна Каренина", "Лев Толстой", "ru", shelf("ru-anna"), "Все счастливые семьи", "I", 6),
  cubas: () =>
    excerpt(
      "Memórias póstumas de Brás Cubas",
      "Machado de Assis",
      "pt-BR",
      work("gutenberg", "g54829.epub"),
      "Algum tempo hesitei",
      "Óbito do autor",
      2,
      MACHADO,
    ),
  casmurro: () =>
    excerpt(
      "Dom Casmurro",
      "Machado de Assis",
      "pt-BR",
      work("gutenberg", "g55752.epub"),
      "Uma noite destas",
      "Do título",
      5,
      MACHADO,
    ),
  "nahan-zh-Hans": () => excerpt("呐喊", "鲁迅", "zh-Hans", shelf("zh-hans-nahan"), "我在年青时候也曾经", "自序", 6),
  "nahan-zh-Hant": () => excerpt("吶喊", "魯迅", "zh-Hant", shelf("zh-hant-nahan"), "我在年青時候也曾經", "自序", 6),
  "quotes-zh-Hans": () =>
    commonplace("摘抄", "", "zh-Hans", [
      preview("zh-Hans"),
      [[passage(shelf("zh-hans-nahan"), "希望是本无所谓有", "也便成了路。")], "鲁迅《故乡》"],
      [[verses("yuexia", "花间")[0]!.slice(0, 2).join("")], "李白《月下独酌》"],
    ]),
  "quotes-zh-Hant": () =>
    commonplace("摘抄", "", "zh-Hant", [
      preview("zh-Hant"),
      [[passage(shelf("zh-hant-nahan"), "希望是本無所謂有", "也便成了路。")], "魯迅《故鄉》"],
      [
        [
          paragraphs(wikisource("chibi"))
            .join("")
            .match(/惟江上之清風.*?用之不竭/)![0] + "……",
        ],
        "蘇軾《前赤壁賦》",
      ],
    ]),
  "quotes-ja": () =>
    commonplace("抜き書き", "", "ja", [
      preview("ja"),
      [[passage(shelf("ja-kusa"), "智に働けば", "人の世は住みにくい。")], "夏目漱石『草枕』"],
      [
        [
          lines(opening(wikisource("kokoro"), "私"))
            .join("")
            .trim()
            .match(/^.*?。.*?。/)![0]
            .replace(/（[ぁ-ん]+）/g, ""),
        ],
        "夏目漱石『こころ』",
      ],
    ]),
  "quotes-es": () =>
    commonplace("Citas", "", "es", [
      preview("es"),
      [
        [passage(shelf("g2000"), "La libertad, Sancho, es", "a los hombres dieron los cielos") + "…"],
        "Miguel de Cervantes · Don Quijote de la Mancha",
      ],
      [
        [today(verses("rima53", "Volverán"), RIMAS)[0]!.slice(0, 2).join(" / ").replace(/,$/, "") + "…"],
        "Gustavo Adolfo Bécquer · Rimas",
      ],
    ]),
};

/** Writes the named books to the work directory and returns their paths by name. */
export function makeBooks(names: readonly string[] = Object.keys(BOOKS)): Record<string, string> {
  mkdirSync(work("books"), { recursive: true });
  return Object.fromEntries(
    names.map((name) => {
      const file = work("books", `${name}.epub`);
      writeFileSync(file, epub(BOOKS[name]!()));
      return [name, file];
    }),
  );
}
if (import.meta.main) console.log(makeBooks(process.argv.length > 2 ? process.argv.slice(2) : undefined));
