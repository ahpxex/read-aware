import { androidFolders } from "../handed-folders";
import { launchReadAwareOnAndroid } from "../mobile";
import { pluginFoldersSuite } from "../plugin-folders";

pluginFoldersSuite({ platform: "the Android emulator", launch: launchReadAwareOnAndroid, folders: androidFolders });
