import { describe, expect, test } from "bun:test";
import { textExtent } from "./text-extent";

describe("textExtent", () => {
  test.each([
    "dilemma",
    "kick the bucket",
    "The Lord of the Rings",
    "J. R. R. Tolkien",
    "Johnson & Johnson Inc.",
    "cats, dogs, etc.",
    "Washington, D.C.",
    "Stop it!",
    "守株待兔",
    "中华人民共和国",
    "インターネットカフェ",
    "引っ越し",
    "göz ardı etmek",
    "",
    "   ",
  ])("%p is a phrase", (text) => expect(textExtent(text)).toBe("phrase"));

  test.each([
    "He had gone.",
    "“Where are you?”",
    "Now comes the dilemma that every programmer meets",
    "他走了。",
    "我不知道他去了哪里",
    "吾輩は猫である。",
    "나는 어제 집에 갔다.",
    "Bunu kim yaptı?",
    "ฉันไม่รู้ว่าเขาไปที่ไหน",
    "First sentence here. Second one there.",
  ])("%p is a passage", (text) => expect(textExtent(text)).toBe("passage"));
});
