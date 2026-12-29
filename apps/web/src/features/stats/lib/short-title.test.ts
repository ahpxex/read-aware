import { expect, test } from "bun:test";
import { shortTitle, shortTitles } from "./short-title";

test("a title is short without its subtitle", () => {
  expect(shortTitle("Frankenstein; or, The Modern Prometheus")).toBe("Frankenstein");
  expect(shortTitle("卡拉马佐夫兄弟（译文名著）")).toBe("卡拉马佐夫兄弟");
  expect(shortTitle("Catch-22")).toBe("Catch-22");
  // Nothing is left of a title that is all brackets.
  expect(shortTitle("（无题）")).toBe("（无题）");
});

test("the volumes of a series keep what tells them apart", () => {
  const titles = shortTitles([
    { id: "1", title: "三体：黑暗森林" },
    { id: "2", title: "三体：死神永生" },
    { id: "3", title: "活着（余华作品）" },
  ]);
  expect([...titles.values()]).toEqual(["三体：黑暗森林", "三体：死神永生", "活着"]);
});
