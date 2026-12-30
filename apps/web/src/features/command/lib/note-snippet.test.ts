import { expect, test } from "bun:test";
import { noteSnippet } from "./note-snippet";

test("a mark is one line, from its beginning while the match is near it", () => {
  expect(noteSnippet("  I went to the woods\n  because I wished", "woods")).toBe(
    "I went to the woods because I wished",
  );
  expect(noteSnippet("I went to the woods", "woods wished")).toBe("I went to the woods");
});

test("a match further in starts the line a few words before it", () => {
  const text = "I went to the woods because I wished to live deliberately, to front only the essential facts of life";
  expect(noteSnippet(text, "Essential")).toBe("…front only the essential facts of life");
  expect(
    noteSnippet(
      "天下大势，分久必合，合久必分。周末七国分争，并入于秦。及秦灭之后，楚、汉分争，又并入于汉。",
      "又并入于汉",
    ),
  ).toBe("…入于秦。及秦灭之后，楚、汉分争，又并入于汉。");
});

test("Turkish is found whichever i was typed, and the line still starts where it matched", () => {
  const text = "İİİ İstanbul’un ışıkları uzaktan görünüyordu, IŞIKLAR birer birer söndü ve şehir karanlıkta kaldı";
  expect(noteSnippet(text, "karanlıkta")).toBe("…söndü ve şehir karanlıkta kaldı");
  expect(noteSnippet(text, "KARANLIKTA")).toBe("…söndü ve şehir karanlıkta kaldı");
});
