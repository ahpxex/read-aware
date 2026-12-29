import type { NativeShell } from "@tests/helpers/native-shell";
import { bookEndTests, bookEndTouchTests } from "./book-end";
import { insetTests } from "./insets";
import { openingTests } from "./opening";
import { pageTests } from "./pages";
import { clickTests, markTests, selectionTests } from "./touching";
import { iosTests, touchTests } from "./fingers";
import { turningTests } from "./turning";
import { unitTests } from "./units";

export type TestCase = { name: string; run: (native: NativeShell) => Promise<void> };

/** The tests by the device they need the page to be. */
export const CASES: Record<string, TestCase[]> = {
  desktop: [
    ...openingTests,
    ...turningTests,
    ...clickTests,
    ...selectionTests,
    ...markTests,
    ...bookEndTests,
    ...unitTests,
    ...pageTests,
    ...insetTests,
  ],
  touch: [...touchTests, ...bookEndTouchTests],
  ios: iosTests,
};
