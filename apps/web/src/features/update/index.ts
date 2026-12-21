/**
 * The update feature's public surface for other features (see the
 * `features-via-public-index` dependency rule).
 */

// App-level: the header's chip and the post-upgrade dialog.
export { UpdateIndicator } from "./components/UpdateIndicator";
export { WhatsNewDialog } from "./components/WhatsNewDialog";
// Settings → About: the shared updater, its channel and how a failure reads.
export { useSoftwareUpdate } from "./hooks/useSoftwareUpdate";
export { getUpdateChannel, setUpdateChannel, subscribeUpdateChannel } from "./lib/update-channel";
export { describeUpdateFailure, type UpdateFailure } from "./lib/update-failure";
export { versionCodename } from "./lib/version-codename";
// Diagnostics name the running version.
export { readCurrentAppVersion } from "./lib/software-update";
