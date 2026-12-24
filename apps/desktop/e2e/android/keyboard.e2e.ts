import { keyboardSuite } from "../keyboard";
import { launchReadAwareOnAndroid, pressAndroidBack, tapAndroidScreen } from "../mobile";

keyboardSuite({
  name: "the Android emulator",
  launch: launchReadAwareOnAndroid,
  tap: tapAndroidScreen,
  putAway: pressAndroidBack,
});
