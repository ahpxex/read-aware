/**
 * A drive other than the one the app's data is on. A move within a volume is
 * a rename; what a reader with a full system drive needs is the copy to
 * another one, so the suites that move files borrow a real one: a small disk
 * image on macOS, `/dev/shm` on Linux, another drive letter on Windows.
 */
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface OtherVolume {
  /** Where the drive is now. */
  folder: string;
  /**
   * The drive is taken out the way a reader does it, which the system refuses
   * while an app has a file on it open, and is back under another path.
   */
  moveElsewhere(): Promise<string>;
  release(): Promise<void>;
}

/** An app may hold a file for a few seconds after its last use, not for good. */
const LET_GO_MS = 30_000;

async function hdiutil(...words: string[]): Promise<void> {
  const child = Bun.spawn(["hdiutil", ...words], { stdout: "ignore", stderr: "pipe" });
  const errors = await new Response(child.stderr).text();
  if ((await child.exited) !== 0) throw new Error(`hdiutil ${words[0]}: ${errors}`);
}

async function onceLetGo(attempt: () => void | Promise<void>): Promise<void> {
  const deadline = Date.now() + LET_GO_MS;
  for (;;) {
    try {
      return await attempt();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await Bun.sleep(500);
    }
  }
}

const scratch = (parent: string) => realpathSync.native(mkdtempSync(join(parent, "readaware-e2e-volume-")));

async function diskImage(): Promise<OtherVolume> {
  const home = scratch(tmpdir());
  const image = join(home, "disk.dmg");
  // ExFAT, as sticks and shared external drives are.
  await hdiutil("create", "-size", "128m", "-fs", "ExFAT", "-volname", "BOOKS", "-layout", "NONE", image);
  const attach = async (folder: string) => {
    mkdirSync(folder);
    await hdiutil("attach", "-nobrowse", "-mountpoint", folder, image);
    return folder;
  };
  let moves = 0;
  const volume: OtherVolume = {
    folder: await attach(join(home, "drive")),
    moveElsewhere: async () => {
      await onceLetGo(() => hdiutil("detach", volume.folder));
      volume.folder = await attach(join(home, `drive at another path ${++moves}`));
      return volume.folder;
    },
    release: async () => {
      await hdiutil("detach", "-force", volume.folder);
      rmSync(home, { recursive: true, force: true });
    },
  };
  return volume;
}

/** A folder standing for the drive: Windows does not rename one with an open file in it either. */
function folderOn(home: string): OtherVolume {
  let moves = 0;
  const volume: OtherVolume = {
    folder: join(home, "drive"),
    moveElsewhere: async () => {
      const elsewhere = join(home, `drive at another path ${++moves}`);
      await onceLetGo(() => renameSync(volume.folder, elsewhere));
      volume.folder = elsewhere;
      return elsewhere;
    },
    release: async () => rmSync(home, { recursive: true, force: true }),
  };
  mkdirSync(volume.folder);
  return volume;
}

export async function otherVolume(): Promise<OtherVolume> {
  if (process.platform === "darwin") return diskImage();
  const roots =
    process.platform === "win32" ? Array.from("CDEFGHIJKLMNOPQRSTUVWXYZ", (letter) => `${letter}:\\`) : ["/dev/shm"];
  const own = statSync(tmpdir()).dev;
  for (const root of roots) {
    try {
      if (statSync(root).dev !== own) return folderOn(scratch(root));
    } catch {
      // No such drive, or one that takes no files (an empty reader, a recovery partition): the next.
    }
  }
  if (process.env.CI) throw new Error("This runner has no second volume to move books to");
  console.warn("No second volume here: the move stays on one, and the copy between drives is left to CI");
  return folderOn(scratch(tmpdir()));
}
