/**
 * A folder on a volume other than the one the app's data is on. A move within
 * a volume is a rename; what a reader with a full system drive needs is the
 * copy to another one, so the suites that move files borrow a real one: a
 * small disk image on macOS, `/dev/shm` on Linux, another drive on Windows.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface OtherVolume {
  folder: string;
  release(): Promise<void>;
}

async function hdiutil(...words: string[]): Promise<void> {
  const child = Bun.spawn(["hdiutil", ...words], { stdout: "ignore", stderr: "pipe" });
  const errors = await new Response(child.stderr).text();
  if ((await child.exited) !== 0) throw new Error(`hdiutil ${words[0]}: ${errors}`);
}

export async function otherVolume(): Promise<OtherVolume> {
  if (process.platform === "darwin") {
    const home = realpathSync.native(mkdtempSync(join(tmpdir(), "readaware-e2e-volume-")));
    const [image, folder] = [join(home, "disk.dmg"), join(home, "mounted")];
    // ExFAT, as sticks and shared external drives are.
    await hdiutil("create", "-size", "128m", "-fs", "ExFAT", "-volname", "BOOKS", "-layout", "NONE", image);
    mkdirSync(folder);
    await hdiutil("attach", "-nobrowse", "-mountpoint", folder, image);
    return {
      folder,
      release: async () => {
        await hdiutil("detach", "-force", folder);
        rmSync(home, { recursive: true, force: true });
      },
    };
  }
  const roots =
    process.platform === "win32" ? Array.from("CDEFGHIJKLMNOPQRSTUVWXYZ", (letter) => `${letter}:\\`) : ["/dev/shm"];
  const own = statSync(tmpdir()).dev;
  for (const root of roots) {
    try {
      if (statSync(root).dev === own) continue;
      const folder = realpathSync.native(mkdtempSync(join(root, "readaware-e2e-volume-")));
      return { folder, release: async () => rmSync(folder, { recursive: true, force: true }) };
    } catch {
      // No such drive, or one that takes no files (an empty reader, a recovery partition): the next.
    }
  }
  if (process.env.CI) throw new Error("This runner has no second volume to move books to");
  console.warn("No second volume here: the move stays on one, and the copy between drives is left to CI");
  const folder = realpathSync.native(mkdtempSync(join(tmpdir(), "readaware-e2e-volume-")));
  return { folder, release: async () => rmSync(folder, { recursive: true, force: true }) };
}
