import { keyboardSuite } from "../keyboard";
import { launchReadAwareOnIos, tapIosScreen } from "../mobile";

keyboardSuite({
  name: "the iOS simulator",
  launch: launchReadAwareOnIos,
  tap: tapIosScreen,
  // A tap beside the field.
  putAway: () => tapIosScreen({ x: 200, y: 200 }),
});
