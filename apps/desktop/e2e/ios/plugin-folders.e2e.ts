import { iosFolders } from "../handed-folders";
import { launchReadAwareOnIos } from "../mobile";
import { pluginFoldersSuite } from "../plugin-folders";

pluginFoldersSuite({ platform: "the iOS simulator", launch: launchReadAwareOnIos, folders: iosFolders });
