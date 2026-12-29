import { expect, test } from "bun:test";
import { spineTitle, spineTitleSize, wrapsOnSpine } from "./spine-title";

test("a spine has the title without its subtitle", () => {
  expect(spineTitle("Frankenstein; or, The Modern Prometheus")).toBe("Frankenstein");
  expect(spineTitle("卡拉马佐夫兄弟（译文名著）")).toBe("卡拉马佐夫兄弟");
  expect(spineTitle("Catch-22")).toBe("Catch-22");
});

test("a word too long for a spine is cut short on one line, not broken over two", () => {
  expect(wrapsOnSpine("The Brothers Karamazov")).toBe(true);
  expect(wrapsOnSpine("Frankenstein")).toBe(true);
  expect(wrapsOnSpine("吾輩は猫である、名前はまだ無い")).toBe(true);
  expect(wrapsOnSpine("Преступление и наказание")).toBe(false);
});

test("the longer the longest word, the smaller the title", () => {
  const share = (title: string) => Number(/([\d.]+)cqi/.exec(spineTitleSize(title))![1]);
  expect(share("Middlemarch")).toBeLessThan(share("War and Peace"));
});
