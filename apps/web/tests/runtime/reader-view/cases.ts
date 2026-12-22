import type { NativeShell } from "@tests/helpers/native-shell";
import { openingTests } from "./opening";
import { clickTests, markTests, selectionTests } from "./touching";
import { turningTests } from "./turning";

export type TestCase = { name: string; run: (native: NativeShell) => Promise<void> };

/** The tests by the device they need the page to be. */
export const CASES: Record<string, TestCase[]> = {
  desktop: [...openingTests, ...turningTests, ...clickTests, ...selectionTests, ...markTests],
};
