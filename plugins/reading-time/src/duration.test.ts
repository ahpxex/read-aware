import { expect, test } from "bun:test";
import { durationText } from "./duration";

test("minutes up to an hour, five-minute steps up to ten, hours beyond", () => {
  const text = (minutes: number) => durationText(minutes, "en");
  expect([0.2, 6.4, 59.4, 61, 83, 598, 754].map(text)).toEqual([
    "1 min",
    "6 min",
    "59 min",
    "1 hr",
    "1 hr 25 min",
    "10 hr",
    "13 hr",
  ]);
});

test("each language abbreviates its own way", () => {
  expect(["zh-Hans", "ja", "de", "tr", "ru"].map((locale) => durationText(80, locale).replace(/\s/g, " "))).toEqual([
    "1小时20分钟",
    "1時間20分",
    "1 Std. 20 Min.",
    "1 sa 20 dk",
    "1 ч 20 мин",
  ]);
});
