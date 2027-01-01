import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import { decodeTextBook, decodeTextStretch } from "@read-aware/core";
import { encodeLegacy } from "./helpers/legacy-encodings";

/** Prose in the encodings its books were in, none of it written for the detector. */
const PROSE: ReadonlyArray<readonly [encoding: string, text: string]> = [
  [
    "gbk",
    "红日初升，其道大光。河出伏流，一泻汪洋。潜龙腾渊，鳞爪飞扬。乳虎啸谷，百兽震惶。鹰隼试翼，风尘吸张。奇花初胎，矞矞皇皇。",
  ],
  [
    "gbk",
    "我冒了严寒，回到相隔二千余里，别了二十余年的故乡去。时候既然是深冬；渐近故乡时，天气又阴晦了，冷风吹进船舱中，呜呜的响。",
  ],
  [
    "big5",
    "我冒了嚴寒，回到相隔二千餘里，別了二十餘年的故鄉去。時候既然是深冬；漸近故鄉時，天氣又陰晦了，冷風吹進船艙中，嗚嗚的響。",
  ],
  [
    "shift_jis",
    "吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。",
  ],
  [
    "euc-jp",
    "吾輩は猫である。名前はまだ無い。どこで生れたかとんと見当がつかぬ。何でも薄暗いじめじめした所でニャーニャー泣いていた事だけは記憶している。",
  ],
  [
    "euc-kr",
    "새침하게 흐린 품이 눈이 올 듯하더니 눈은 아니 오고 얼다가 만 비가 추적추적 내리는 날이었다. 이날이야말로 동소문 안에서 인력거꾼 노릇을 하는 김 첨지에게는 오래간만에도 닥친 운수 좋은 날이었다.",
  ],
  [
    "windows-1251",
    "Все счастливые семьи похожи друг на друга, каждая несчастливая семья несчастлива по-своему. Всё смешалось в доме Облонских.",
  ],
  ["koi8-r", "Все счастливые семьи похожи друг на друга, каждая несчастливая семья несчастлива по-своему."],
  ["ibm866", "Все счастливые семьи похожи друг на друга, каждая несчастливая семья несчастлива по-своему."],
  [
    "windows-1251",
    "Реве та стогне Дніпр широкий, сердитий вітер завива, додолу верби гне високі, горами хвилю підійма.",
  ],
  [
    "windows-1252",
    "Longtemps, je me suis couché de bonne heure. Parfois, à peine ma bougie éteinte, mes yeux se fermaient.",
  ],
  [
    "windows-1252",
    "Ilsebill salzte nach. Bevor gezeugt wurde, gab es Hammelschulter zu Bohnen und Birnen, weil Anfang Oktober für später.",
  ],
  [
    "windows-1252",
    "En un lugar de la Mancha, de cuyo nombre no quiero acordarme, no ha mucho tiempo que vivía un hidalgo; años atrás, señor.",
  ],
  ["windows-1252", "She said “no” — and that’s all… the café was closed."],
  [
    "windows-1252",
    "Þá mælti Gunnar: „Fögur er hlíðin, svo að mér hefir hún aldrei jafnfögur sýnst, bleikir akrar og slegin tún.“",
  ],
  [
    "windows-1250",
    "Litwo! Ojczyzno moja! ty jesteś jak zdrowie. Ile cię trzeba cenić, ten tylko się dowie, kto cię stracił. Książę łączył żółte źdźbła.",
  ],
  [
    "windows-1254",
    "Galip yatağın başından ucuna kadar uzanan mavi kareli yorganın engebeleri, gölgeli vadileri ve mavi yumuşak tepeleriyle örtülü karanlıkta Rüya’nın şişip inen göğsü, ılık ağzı.",
  ],
  [
    "windows-1253",
    "Σα βγεις στον πηγαιμό για την Ιθάκη, να εύχεσαι να ’ναι μακρύς ο δρόμος, γεμάτος περιπέτειες, γεμάτος γνώσεις.",
  ],
  ["windows-1255", "בראשית ברא אלהים את השמים ואת הארץ. והארץ היתה תהו ובהו וחשך על פני תהום."],
  [
    "windows-1256",
    "كان يا ما كان في قديم الزمان ملك من ملوك ساسان بجزائر الهند والصين صاحب جند وأعوان وخدم وحشم له ولدان",
  ],
  ["windows-874", "กาลครั้งหนึ่งนานมาแล้ว มีชายคนหนึ่งอาศัยอยู่ในหมู่บ้านเล็กๆ ริมแม่น้ำ เขามีลูกสาวสองคน"],
];

describe("the encoding of a text file", () => {
  test.each(PROSE)("%s", (encoding, text) => {
    const bytes = encodeLegacy(text, encoding);
    const decoded = new TextDecoder(encoding).decode(bytes);
    // The sample is in the encoding, or says nothing about it.
    expect(decoded.replaceAll("?", "")).toBe(text.replaceAll("?", ""));
    expect(decodeTextBook(bytes)).toBe(decoded);
  });

  test("any longer part of a book is read as the whole is, with English around it and a wrong byte in it", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...PROSE.filter(([, text]) => (text.match(/[^ -~]/g) ?? []).length > 40)),
        fc.nat(),
        fc.boolean(),
        fc.option(fc.nat(), { nil: undefined }),
        ([encoding, text], from, english, wrong) => {
          const start = from % Math.floor(text.length / 3);
          // A wrong byte may put the rest of its line out of step, in any reader.
          const lines = `${Array.from(text).slice(start).join("")}\r\n`.repeat(4);
          const part = `${english ? "Chapter 1. It was on a dark night.\r\n\r\n" : ""}${lines}`;
          const bytes = encodeLegacy(part, encoding);
          if (wrong !== undefined) bytes[wrong % bytes.length] = 0xff;
          expect(decodeTextBook(bytes)).toBe(new TextDecoder(encoding).decode(bytes));
        },
      ),
      { numRuns: 600 },
    );
  });

  test("a file read a piece at a time, as the assistant does, is the book", () => {
    for (const [encoding, text] of PROSE) {
      const file = encodeLegacy(`${text}\r\n`.repeat(6), encoding);
      for (const size of [256, 601, 999]) {
        let read = "";
        for (let offset = 0; offset < file.length; ) {
          const ends = { first: offset === 0, last: offset + size >= file.length };
          const piece = decodeTextStretch(file.subarray(0, size), file.subarray(offset, offset + size), ends);
          expect(piece?.bytes, encoding).toBeGreaterThan(0);
          read += piece!.text;
          offset += piece!.bytes;
        }
        expect([encoding, size, read]).toEqual([encoding, size, decodeTextBook(file)]);
      }
    }
  });

  test("UTF-16 without its mark, and UTF-8 with a few wrong bytes", () => {
    for (const text of [
      "Chapter 1\n\nOne two three.\n",
      "第一章\n\n我冒了严寒，回到相隔二千余里\n\n别了二十余年的故乡去\n",
    ])
      for (const little of [true, false]) {
        const bytes = new Uint8Array(text.length * 2);
        const view = new DataView(bytes.buffer);
        for (let at = 0; at < text.length; at++) view.setUint16(at * 2, text.charCodeAt(at), little);
        expect(decodeTextBook(bytes)).toBe(text);
      }
    const bytes = new TextEncoder().encode(PROSE[1]![1].repeat(3));
    bytes[30] = 0xff;
    bytes[300] = 0xff;
    expect(decodeTextBook(bytes)).toBe(new TextDecoder().decode(bytes));
    expect(decodeTextBook(new TextEncoder().encode("one\0\ntwo\0\nthree\0\nfour\0"))).toBe("one\ntwo\nthree\nfour");
  });
});
