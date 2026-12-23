import { launchReadAwareOnIos, turnIos } from "../mobile";
import { safeAreaSuite } from "../safe-areas";

safeAreaSuite({
  name: "the iOS simulator",
  launch: launchReadAwareOnIos,
  turn: turnIos,
  landscapeStatusBar: false,
});
