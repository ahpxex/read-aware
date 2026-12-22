import { isAndroid, isMobileOS, isTauri } from "@/platform/environment";
import { isInternalBundle } from "@/platform/app-identity";
import { betaManifestUrl } from "@/platform/update-channel";
import { getUpdateChannel } from "@/platform/update-channel";
import { invoke } from "@/platform/ipc";
import { AppError, ERR_UPDATE_NOT_READY, ERR_UPDATE_RESTART_FAILED, ERR_UPDATE_UNAVAILABLE } from "@read-aware/core";

export type AvailableSoftwareUpdate = {
  currentVersion: string;
  version: string;
};

export type DownloadProgress = {
  phase: "downloading" | "installing";
  progress: number | null;
};

/**
 * How an install ended: Android hands the APK to the system installer
 * (`installer-started`) or waits for the install permission
 * (`permission-required`); the desktop updater has replaced the app on disk,
 * which runs once the app restarts (`restart-required`).
 */
export type InstallSoftwareUpdateResult = "installer-started" | "permission-required" | "restart-required";

// The Rust commands bound their own network timeouts (15s manifest / 300s APK),
// so these only fire if the invoke response itself is lost — a real Android IPC
// failure mode (and, historically, a panicked command). Without them the UI
// would sit on "checking"/"downloading" forever with no way to retry.
const ANDROID_CHECK_TIMEOUT_MS = 45_000;
const ANDROID_INSTALL_TIMEOUT_MS = 6 * 60_000;

/** An update command that answers within `timeoutMs`, or rejects with `ui/timeout`. */
export async function invokeWithTimeout<T>(
  command: string,
  timeoutMs: number,
  args?: Record<string, unknown>,
): Promise<T> {
  let timer: number | undefined;
  try {
    return await Promise.race([
      invoke<T>(command, args),
      new Promise<never>((_, reject) => {
        timer = window.setTimeout(
          () => reject(new AppError("ui/timeout", "The update service did not respond in time.")),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    window.clearTimeout(timer);
  }
}

/** Whether the last desktop check parked an update in Rust state. */
let desktopUpdateReady = false;

export function canUseSoftwareUpdater(): boolean {
  return !import.meta.env.DEV && !isInternalBundle() && isTauri() && (isAndroid() || !isMobileOS());
}

export async function readCurrentAppVersion(): Promise<string | null> {
  if (!isTauri()) return null;
  const { getVersion } = await import("@tauri-apps/api/app");
  return getVersion();
}

export async function findSoftwareUpdate(): Promise<AvailableSoftwareUpdate | null> {
  if (!canUseSoftwareUpdater()) return null;

  // Beta: the rolling `beta` release's manifest, a fixed github.com download
  // URL that the release workflow moves to every semver-newer release. Stable:
  // the endpoint baked into tauri.conf.json (GitHub's `releases/latest`, no
  // pre-releases). Neither channel touches the rate-limited GitHub API, and a
  // failing beta check surfaces as an error rather than silently reporting the
  // stable release as the newest.
  const beta = getUpdateChannel() === "beta";

  if (isAndroid()) {
    const manifestUrl = beta ? betaManifestUrl("latest-android.json") : null;
    return invokeWithTimeout<AvailableSoftwareUpdate | null>("android_update_check", ANDROID_CHECK_TIMEOUT_MS, {
      manifestUrl,
    });
  }

  desktopUpdateReady = false;
  const endpoint = beta ? betaManifestUrl("latest.json") : null;
  const found = await invoke<AvailableSoftwareUpdate | null>("desktop_update_check", { endpoint });
  desktopUpdateReady = found !== null;
  return found;
}

export async function installSoftwareUpdate(
  onProgress: (progress: DownloadProgress) => void,
): Promise<InstallSoftwareUpdateResult> {
  if (!canUseSoftwareUpdater())
    throw new AppError(ERR_UPDATE_UNAVAILABLE, "Software updates are unavailable in this app environment.");
  if (isAndroid()) {
    onProgress({ phase: "downloading", progress: null });
    return invokeWithTimeout<InstallSoftwareUpdateResult>("android_update_install", ANDROID_INSTALL_TIMEOUT_MS);
  }

  if (!desktopUpdateReady) throw new AppError(ERR_UPDATE_NOT_READY, "No software update is ready to install.");

  onProgress({ phase: "downloading", progress: null });
  const { listen } = await import("@tauri-apps/api/event");
  const unlisten = await listen<{ downloaded: number; total: number | null; finished: boolean }>(
    "ra-desktop-update-progress",
    (event) => {
      const { downloaded, total, finished } = event.payload;
      if (finished) {
        onProgress({ phase: "installing", progress: 100 });
        return;
      }
      onProgress({
        phase: "downloading",
        progress: total ? Math.min(100, Math.round((downloaded / total) * 100)) : null,
      });
    },
  );

  try {
    await invoke("desktop_update_install");
  } finally {
    unlisten();
  }

  desktopUpdateReady = false;
  return "restart-required";
}

/**
 * Restarts the app into the update the desktop updater installed. A relaunch
 * the process plugin refuses rejects `update/restart-failed`: the update stays
 * installed, so restarting again (or quitting and reopening) finishes it.
 */
export async function restartIntoInstalledUpdate(): Promise<void> {
  try {
    const { relaunch } = await import("@tauri-apps/plugin-process");
    await relaunch();
  } catch (error) {
    throw new AppError(ERR_UPDATE_RESTART_FAILED, "The app could not restart into the installed update.", {
      cause: error,
      retryable: true,
    });
  }
}
