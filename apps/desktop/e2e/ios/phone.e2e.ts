import { launchReadAwareOnIos, swipeIosScreen } from "../mobile";
import { phoneSuite } from "../phone";

phoneSuite("the iOS simulator", launchReadAwareOnIos, swipeIosScreen);
