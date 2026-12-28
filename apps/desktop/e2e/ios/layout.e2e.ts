import { launchReadAwareOnIos } from "../mobile";
import { phoneLayoutSuite } from "../phone-layout";

phoneLayoutSuite({
  name: "the iOS simulator",
  launch: launchReadAwareOnIos,
  languages: ["en", "ru", "ja"],
});
