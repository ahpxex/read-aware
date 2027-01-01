import { expect, test } from "bun:test";
import { foundSnippet, messageWords } from "./found-snippet";

test("a mark is one line, from its beginning while the match is near it", () => {
  expect(foundSnippet("  I went to the woods\n  because I wished", "woods")).toBe(
    "I went to the woods because I wished",
  );
  expect(foundSnippet("I went to the woods", "woods wished")).toBe("I went to the woods");
});

test("a match further in starts the line a few words before it", () => {
  const text = "I went to the woods because I wished to live deliberately, to front only the essential facts of life";
  expect(foundSnippet(text, "Essential")).toBe("…front only the essential facts of life");
  expect(
    foundSnippet(
      "天下大势，分久必合，合久必分。周末七国分争，并入于秦。及秦灭之后，楚、汉分争，又并入于汉。",
      "又并入于汉",
    ),
  ).toBe("…入于秦。及秦灭之后，楚、汉分争，又并入于汉。");
});

test("Turkish is found whichever i was typed, and the line still starts where it matched", () => {
  const text = "İİİ İstanbul’un ışıkları uzaktan görünüyordu, IŞIKLAR birer birer söndü ve şehir karanlıkta kaldı";
  expect(foundSnippet(text, "karanlıkta")).toBe("…söndü ve şehir karanlıkta kaldı");
  expect(foundSnippet(text, "KARANLIKTA")).toBe("…söndü ve şehir karanlıkta kaldı");
});

test("a message is the words it shows, without the signs they are marked up with", () => {
  expect(
    messageWords(
      "## Two readings\n\n- **Ivan** says _all is permitted_[^1]\n- see [chapter 5](readaware://x) and `quote`\n\n| Who | What |\n| --- | --- |\n| Zosima | bows |",
    )
      .replace(/\s+/g, " ")
      .trim(),
  ).toBe("Two readings Ivan says _all is permitted_ see chapter 5 and quote Who What Zosima bows");
  expect(messageWords("2 * 3 * 4 and snake_case_name")).toBe("2 * 3 * 4 and snake_case_name");
});
