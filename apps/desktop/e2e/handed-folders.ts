/**
 * Folders of a phone's own storage, and the system's folder picker that hands
 * one to ReadAware. A phone has no stand-in for its picker (Understudy's are
 * for desktop dialogs), and the picker is what gives ReadAware its lasting
 * access, so the tests press the real one.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { iosFilesStorage } from "./hand-over";
import { pressAndroidBack, testEmulator, testSimulator } from "./mobile";
import { REPO_ROOT, run } from "./readaware";

export interface HandedFolders {
  /** Makes an empty folder where the picker finds it. */
  make(name: string): Promise<void>;
  remove(name: string): Promise<void>;
  exists(name: string): Promise<boolean>;
  /** The names in the folder, sorted. */
  list(name: string): Promise<string[]>;
  /** A file's text, or "" where there is none yet. */
  read(name: string, file: string): Promise<string>;
  /** Chooses the folder in the picker that is opening. */
  choose(name: string): Promise<void>;
  /** Closes the picker that is opening without choosing. */
  cancel(): Promise<void>;
}

const PICKER_TIMEOUT_MS = 20_000;

/** Asks `find` until it finds something. */
async function waitFor<T>(what: string, find: () => Promise<T | undefined>): Promise<T> {
  const end = Date.now() + PICKER_TIMEOUT_MS;
  for (;;) {
    const found = await find();
    if (found !== undefined) return found;
    if (Date.now() > end) throw new Error(`The system's folder picker shows no ${what}`);
    await Bun.sleep(300);
  }
}

// iOS

type IosPoint = readonly [x: number, y: number];

/** Where the picker of an iPhone 17 Pro has its controls, in points. */
const IOS_PICKER = {
  close: [38, 110],
  open: [352, 111],
  browse: [287, 822],
  title: [130, 110],
} as const satisfies Record<string, IosPoint>;

/**
 * Where the picker shows a name, and where to tap what it names: in the first
 * two rows of a place the picture above it, since a tap on the name renames; in
 * the list of places, which a picker without a last place starts with, itself.
 */
const IOS_PLACES: { name: IosPoint; tap: IosPoint }[] = [
  ...[315, 470].flatMap((y) => [71, 201, 331].map((x) => ({ name: [x, y] as const, tap: [x, y - 55] as const }))),
  ...Array.from({ length: 10 }, (_, row) => [130, 190 + row * 26] as const).map((at) => ({ name: at, tap: at })),
];

/**
 * What stands at a point of the simulator's screen. The picker is another
 * process's, whose elements AXe lists none of but finds by their place.
 */
async function iosLabelAt([x, y]: IosPoint): Promise<string> {
  const { udid } = await testSimulator();
  // AXe fails for a point with nothing at it, as while the picker comes and goes.
  const answer = await run(["axe", "describe-ui", "--point", `${x},${y}`, "--udid", udid], REPO_ROOT).catch(
    (error: Error) => {
      if (error.message.includes("No translation object")) return "[]";
      throw error;
    },
  );
  const found = JSON.parse(answer) as unknown;
  const element = (Array.isArray(found) ? found[0] : found) as { AXLabel?: string | null } | undefined;
  return element?.AXLabel ?? "";
}

async function iosTap([x, y]: IosPoint): Promise<void> {
  const { udid } = await testSimulator();
  await run(["axe", "tap", "-x", String(x), "-y", String(y), "--post-delay", "1", "--udid", udid], REPO_ROOT);
}

/** Taps the control once it is there under one of its names. */
async function iosPress(at: IosPoint, names: RegExp): Promise<void> {
  await waitFor(`button ${names}`, async () => (names.test(await iosLabelAt(at)) ? true : undefined));
  await iosTap(at);
}

/** The names the picker shows, each with where to tap for it. */
function iosPlaces(): Promise<{ tap: IosPoint; name: string }[]> {
  return Promise.all(IOS_PLACES.map(async ({ name, tap }) => ({ tap, name: await iosLabelAt(name) })));
}

async function iosFolder(name: string): Promise<string> {
  const { udid } = await testSimulator();
  return join(await iosFilesStorage(udid), name);
}

/** Folders of "On My iPhone", which are directories of this Mac. */
export const iosFolders: HandedFolders = {
  make: async (name) => {
    mkdirSync(await iosFolder(name), { recursive: true });
  },
  remove: async (name) => rmSync(await iosFolder(name), { recursive: true, force: true }),
  exists: async (name) => existsSync(await iosFolder(name)),
  list: async (name) => readdirSync(await iosFolder(name)).sort(),
  read: async (name, file) => {
    const path = join(await iosFolder(name), file);
    return existsSync(path) ? readFileSync(path, "utf8") : "";
  },
  choose: async (name) => {
    await iosPress(IOS_PICKER.browse, /^Browse$/);
    // It starts where the last pick ended: among the places, in one of them, or in the folder itself.
    const inside = async () => (await iosLabelAt(IOS_PICKER.title)).startsWith(name);
    await waitFor(`folder ${name}`, async () => {
      if (await inside()) return true;
      const places = await iosPlaces();
      const next = [name, "On My iPhone"].flatMap((to) => places.filter((place) => place.name.startsWith(to)))[0];
      if (next) await iosTap(next.tap);
      else if (/^Browse$/.test(await iosLabelAt(IOS_PICKER.close))) await iosTap(IOS_PICKER.close);
      return undefined;
    });
    await iosPress(IOS_PICKER.open, /^Open$/);
  },
  cancel: async () => {
    // Inside a place the button leads back to the list of places; Recents has the way out.
    await iosPress(IOS_PICKER.browse, /^Browse$/);
    await iosTap([115, 822]);
    await iosPress(IOS_PICKER.close, /^(?:Cancel|Close)$/i);
  },
};

// Android

const ANDROID_FOLDERS = "/sdcard/Documents";
/** Where the emulator writes what is on its screen. */
const ANDROID_SCREEN = "/sdcard/readaware-e2e-screen.xml";
const ANDROID_PICKERS = ["com.google.android.documentsui", "com.android.documentsui"];

const androidFolder = (name: string) => `${ANDROID_FOLDERS}/${name}`;

/** Runs a command on the emulator, each argument passed as it is. */
async function androidShell(...command: string[]): Promise<string> {
  return (await testEmulator()).shell(...command);
}

/** Taps the element of the screen in front whose words match, once it is there and can be. */
async function androidPress(words: RegExp): Promise<void> {
  const [x, y] = await waitFor(String(words), async () => {
    // It fails while the screen still moves.
    const screen = await androidShell("uiautomator", "dump", ANDROID_SCREEN)
      .then(() => androidShell("cat", ANDROID_SCREEN))
      .catch(() => "");
    for (const [node] of screen.matchAll(/<node [^>]*>/g)) {
      const said = [...node.matchAll(/ (?:text|content-desc)="([^"]*)"/g)].map((match) => match[1] ?? "");
      const at = node
        .match(/ bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
        ?.slice(1)
        .map(Number);
      if (at && node.includes('enabled="true"') && said.some((text) => words.test(text)))
        return [(at[0]! + at[2]!) / 2, (at[1]! + at[3]!) / 2] as const;
    }
    return undefined;
  });
  await androidShell("input", "tap", String(Math.round(x)), String(Math.round(y)));
}

/** Folders in the emulator's Documents. */
export const androidFolders: HandedFolders = {
  make: async (name) => {
    await androidShell("mkdir", "-p", androidFolder(name));
    // The picker opens where it was last closed; without its memory, at the top of the storage.
    for (const picker of ANDROID_PICKERS) await androidShell("pm", "clear", picker).catch(() => {});
  },
  remove: async (name) => {
    await androidShell("rm", "-rf", androidFolder(name));
  },
  exists: async (name) => (await androidShell("ls", ANDROID_FOLDERS)).split("\n").some((line) => line.trim() === name),
  list: async (name) =>
    (await androidShell("ls", "-A", androidFolder(name)))
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .sort(),
  read: (name, file) => androidShell("cat", `${androidFolder(name)}/${file}`).catch(() => ""),
  choose: async (name) => {
    await androidPress(/^Documents$/);
    await androidPress(new RegExp(`^${name}$`));
    await androidPress(/^use this folder$/i);
    await androidPress(/^allow$/i);
  },
  cancel: async () => {
    await waitFor("window", async () =>
      (await androidShell("dumpsys", "window", "displays")).match(/mCurrentFocus=.*documentsui/) ? true : undefined,
    );
    await pressAndroidBack();
  },
};
