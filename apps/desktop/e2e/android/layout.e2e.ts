import { launchReadAwareOnAndroid, tapAndroidScreen } from "../mobile";
import { phoneLayoutSuite } from "../phone-layout";

phoneLayoutSuite({
  name: "the Android emulator",
  launch: launchReadAwareOnAndroid,
  languages: ["en", "de", "fr"],
  tap: tapAndroidScreen,
});
