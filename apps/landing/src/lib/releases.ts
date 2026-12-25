// Download links for the latest stable GitHub release, built without depending
// on any network call — or on knowing the version. Every stable release
// uploads each installer twice: under its versioned name
// (`ReadAware-vX.Y.Z-<platform>-<arch>.<ext>`) and under a version-less stable
// alias (`ReadAware-<platform>-<arch>.<ext>`); see .github/workflows/release.yml,
// "Collect release assets" — keep the alias names below in sync with it. The
// links use `releases/latest/download/<alias>`, which GitHub resolves to the
// newest NON-prerelease release: pre-releases never surface here, and a
// deployed landing can never advertise a version that was not actually
// released. (Baking the version from tauri.conf.json did exactly that once —
// 0.3.0 was bumped on main without being tagged, and every download button
// 404ed.)
//
// The GitHub API is only used to decorate copy with the current version number
// when it happens to respond. It is unauthenticated and rate-limited per
// client IP (60/h — routinely exhausted behind shared proxy egress), so
// nothing the download buttons depend on may touch it: it broke the buttons
// once already. Fetching `releases/latest/download/latest.json` from script is
// not an option either — github.com serves that redirect without CORS headers,
// so browsers refuse it (plain <a href> navigation is exempt, which is why the
// alias hrefs work at all).

const REPO = "ahpxex/read-aware";

export const REPO_URL = `https://github.com/${REPO}`;
export const RELEASES_URL = `${REPO_URL}/releases/latest`;

/**
 * The shipped release tag, shown beside the download call-to-action.
 * HARDCODED on purpose: it used to come from the GitHub API at runtime,
 * which is rate-limited per client IP — so the version blinked in for some
 * visitors and stayed missing for others. A constant is always right in the
 * prerendered HTML and costs one line in the publishing pipeline, which
 * already touches this repo's copy on every release. Display only — download
 * links stay version-free stable aliases.
 */
export const CURRENT_RELEASE_TAG = "v0.7.2";

export type PlatformId = "macos" | "windows" | "linux" | "android" | "ios";

/** Names a link's wording in the site copy (`home.download.links`). */
export type DownloadLinkId =
  | "macosArm"
  | "macosIntel"
  | "windowsInstaller"
  | "windowsPortable"
  | "linuxAppImage"
  | "linuxDeb"
  | "linuxRpm"
  | "androidApk"
  | "iosTestFlight";

export type DownloadLink = {
  id: DownloadLinkId;
  url: string;
  /** Short format shown beside the platform in the download menu (e.g. "dmg"). */
  format: string;
};

/**
 * Public TestFlight invitation for the iOS beta. iOS ships through App Store
 * Connect, not GitHub releases, so it has no stable-alias asset; the
 * invitation is the install path until the App Store listing exists.
 */
export const TESTFLIGHT_URL = "https://testflight.apple.com/join/Za2HV7kF";

export type PlatformDownload = {
  id: PlatformId;
  name: string;
  /** Recommended installer for the platform, or null when unavailable. */
  primary: DownloadLink | null;
  /** Alternative packages (e.g. portable `.zip`, `.deb`, `.rpm`). */
  extras: DownloadLink[];
  /** Announced but not yet shipping. */
  comingSoon?: boolean;
};

const link = (id: DownloadLinkId, alias: string): DownloadLink => ({
  id,
  url: `${REPO_URL}/releases/latest/download/ReadAware-${alias}`,
  format: alias.slice(alias.lastIndexOf(".") + 1),
});

/** Per-platform downloads through the version-less stable-alias assets. */
export const DOWNLOADS: PlatformDownload[] = [
  {
    id: "macos",
    name: "macOS",
    primary: link("macosArm", "macos-arm64.dmg"),
    extras: [link("macosIntel", "macos-x64.dmg")],
  },
  {
    id: "windows",
    name: "Windows",
    primary: link("windowsInstaller", "windows-x64-setup.exe"),
    extras: [
      // v0.2.10 predates the portable bundle, so this alias 404s until the
      // next stable release ships; every release from then on carries it.
      link("windowsPortable", "windows-x64-portable.zip"),
    ],
  },
  {
    id: "linux",
    name: "Linux",
    primary: link("linuxAppImage", "linux-x64.AppImage"),
    extras: [link("linuxDeb", "linux-x64.deb"), link("linuxRpm", "linux-x64.rpm")],
  },
  {
    id: "android",
    name: "Android",
    primary: link("androidApk", "android-arm64.apk"),
    extras: [],
  },
  {
    id: "ios",
    name: "iOS",
    primary: { id: "iosTestFlight", url: TESTFLIGHT_URL, format: "TestFlight" },
    extras: [],
  },
];

/** Best-effort OS guess from the user agent, to feature the right download. */
export function detectPlatform(
  userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "",
): PlatformId | null {
  if (/android/i.test(userAgent)) return "android";
  if (/iphone|ipad|ipod/i.test(userAgent)) return "ios";
  if (/mac/i.test(userAgent)) return "macos";
  if (/win/i.test(userAgent)) return "windows";
  if (/linux/i.test(userAgent)) return "linux";
  return null;
}
