/**
 * Another app handing ReadAware a book: a reader's file, put on the device and
 * opened in or shared to ReadAware from the system's own Files app. Whether
 * the system offers ReadAware for a format at all is half of what this tests:
 * iOS goes by the content types an app declares, Android by the type it gives
 * the file itself, and both once left ReadAware out for most formats.
 */
import { existsSync, mkdirSync } from "node:fs";
import { copyFile, rm } from "node:fs/promises";
import { basename, join } from "node:path";
import { MOBILE_IDENTIFIER, testEmulator, testSimulator } from "./mobile";
import { REPO_ROOT, run } from "./readaware";

// iOS

const IOS_FILES = "com.apple.DocumentsApp";

/** The directory of this Mac behind "On My iPhone" in the simulator's Files app. */
export async function iosFilesStorage(udid: string): Promise<string> {
  const groups = await run(["xcrun", "simctl", "get_app_container", udid, IOS_FILES, "groups"], REPO_ROOT);
  const container = groups
    .split("\n")
    .find((line) => line.startsWith("group.com.apple.FileProvider.LocalStorage\t"))
    ?.split("\t")[1]
    ?.trim();
  if (!container || !existsSync(container)) throw new Error(`The simulator's Files app has no storage:\n${groups}`);
  const storage = join(container, "File Provider Storage");
  mkdirSync(storage, { recursive: true });
  return storage;
}

/** Opens `file` in the simulator's Files app and shares it to ReadAware, as a reader does. */
export async function shareFromIosFiles(file: string): Promise<void> {
  const { udid } = await testSimulator();
  const axe = (...args: string[]) => run(["axe", ...args, "--udid", udid], REPO_ROOT);
  const storage = await iosFilesStorage(udid);
  const copy = join(storage, basename(file));
  await copyFile(file, copy);
  try {
    // A preview left open by the last test would stay in front.
    await run(["xcrun", "simctl", "terminate", udid, IOS_FILES], REPO_ROOT).catch(() => {});
    await run(["xcrun", "simctl", "openurl", udid, `shareddocuments://${encodeURI(copy)}`], REPO_ROOT);
    await axe("tap", "--label", "Share", "--wait-timeout", "20", "--post-delay", "2");
    // The share sheet belongs to another process, which AXe does not see into:
    // ReadAware is the only app on the test simulator that takes books, so its
    // icon is the first in the row of apps, in the sheet's half-height place.
    await axe("tap", "-x", "68", "-y", "655", "--post-delay", "1");
  } finally {
    await rm(copy, { force: true });
  }
}

// Android

const ANDROID_DOWNLOADS = "/sdcard/Download";

/** Puts `file` into the emulator's downloads, where the system gives it an address and a type of its own choosing. */
async function addToAndroidDownloads(file: string): Promise<{ uri: string; type: string }> {
  const emulator = await testEmulator();
  const name = basename(file);
  const path = `${ANDROID_DOWNLOADS}/${name}`;
  await emulator.adb("push", file, path);
  await emulator.shell("content", "call", "--uri", "content://media", "--method", "scan_file", "--arg", path);
  const files = await emulator.shell(
    ...["content", "query", "--uri", "content://media/external/file"],
    ...["--projection", "_id:mime_type:_display_name"],
  );
  const [, id, type] =
    files
      .split("\n")
      .map((row) => row.match(/_id=(\d+), mime_type=([^,]+), _display_name=(.*)$/))
      .find((row) => row?.[3]?.trim() === name) ?? [];
  if (!id || !type) throw new Error(`The emulator's media store does not list ${name}:\n${files}`);
  return { uri: `content://media/external/file/${id}`, type };
}

/**
 * Opens `file` in ReadAware as a file manager does: a request to view it, by
 * the type the system gave it, which reaches ReadAware only if it says it
 * takes that type. `flags` are the request's own, besides leave to read.
 */
export async function openInAndroidApp(file: string, flags = 0): Promise<void> {
  const { uri, type } = await addToAndroidDownloads(file);
  const emulator = await testEmulator();
  const started = await emulator.shell(
    ...["am", "start", "-W", "-a", "android.intent.action.VIEW", "-d", uri, "-t", type],
    ...["-f", String(flags), "--grant-read-uri-permission", MOBILE_IDENTIFIER],
  );
  if (/Error|unable to resolve/i.test(started)) throw new Error(`Nothing opens ${type}: ${started}`);
}

/** Opens the emulator's Files app at the downloads, picks `file` and shares it to ReadAware, as a reader does. */
export async function shareFromAndroidFiles(file: string): Promise<void> {
  await addToAndroidDownloads(file);
  const emulator = await testEmulator();
  await emulator.shell(
    ...["am", "start", "-W", "-a", "android.intent.action.VIEW", "-t", "vnd.android.document/root"],
    ...["-d", "content://com.android.providers.downloads.documents/root/downloads"],
  );
  await touchAndroid(`text="${basename(file)}"`, 900);
  await touchAndroid('content-desc="Share"');
  await touchAndroid('text="ReadAware"');
}

/** Touches the middle of the first element on the emulator's screen with `attribute`, for `ms`, once it is there. */
async function touchAndroid(attribute: string, ms = 60): Promise<void> {
  const emulator = await testEmulator();
  const dump = "/sdcard/understudy-screen.xml";
  const deadline = Date.now() + 20_000;
  let last = "";
  while (Date.now() < deadline) {
    // It fails while the screen keeps moving.
    const screen = await emulator
      .shell("sh", "-c", `uiautomator dump ${dump} >/dev/null && cat ${dump} && rm ${dump}`)
      .catch(() => "");
    const element = screen.split("<node ").find((node) => node.includes(attribute));
    const [, left, top, right, bottom] = element?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/) ?? [];
    const place = `${left},${top},${right},${bottom}`;
    // Twice in the same place: a sheet that is still sliding in would be missed.
    if (bottom && place === last) {
      const at = [(Number(left) + Number(right)) / 2, (Number(top) + Number(bottom)) / 2].map((n) =>
        String(Math.round(n)),
      );
      await emulator.shell("input", "swipe", ...at, ...at, String(ms));
      return;
    }
    last = bottom ? place : "";
  }
  throw new Error(`The emulator's screen never showed ${attribute}`);
}

/** Removes what a suite left in the emulator's downloads. */
export async function clearAndroidDownloads(files: string[]): Promise<void> {
  const emulator = await testEmulator();
  for (const file of files) await emulator.shell("rm", "-f", `${ANDROID_DOWNLOADS}/${basename(file)}`);
}
