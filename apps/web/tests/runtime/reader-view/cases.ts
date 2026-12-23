import type { NativeShell } from "@tests/helpers/native-shell";
import { completionTests } from "./completion";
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
    ...completionTests,
    ...unitTests,
    ...pageTests,
    ...insetTests,
  ],
  touch: touchTests,
  ios: iosTests,
};
