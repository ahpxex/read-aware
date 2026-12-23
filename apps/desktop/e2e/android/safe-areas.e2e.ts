import { afterAll, beforeAll } from "bun:test";
import { launchReadAwareOnAndroid, setAndroidNavigation, turnAndroid } from "../mobile";
import { safeAreaSuite } from "../safe-areas";

// The three buttons cover more than the gesture strip: twice its height
// upright, and a whole side of the screen in landscape.
beforeAll(() => setAndroidNavigation("threebutton"));
afterAll(() => setAndroidNavigation("gestural"));

safeAreaSuite({
  name: "the Android emulator",
  launch: launchReadAwareOnAndroid,
  turn: turnAndroid,
  landscapeStatusBar: true,
});
