import { expect, test } from "bun:test";
import { stockHues } from "./check-color-classes";

test("a stock hue is found behind variants, on any side and with an opacity", () => {
  expect(stockHues("border dark:hover:bg-emerald-950/40 border-l-red-700 !text-rose-50")).toEqual([
    "bg-emerald-950/40",
    "border-l-red-700",
    "text-rose-50",
  ]);
});

test("tokens, neutrals and other words with a color's name are not", () => {
  expect(stockHues("text-danger bg-scrim bg-stone-950/75 text-white/70 mark-yellow data-blue-line red-700")).toEqual(
    [],
  );
});
