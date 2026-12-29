import { afterEach, beforeEach, expect, test } from "bun:test";
import { installNativeShell, type NativeShell } from "@tests/helpers/native-shell";
import { ResourceOwner } from "../services/resource-owner";
import { resourceAdapter } from "../services/resources";
import { onAppEvent } from "../platform/app-events";
import { chooseBookCoverResource } from "./library-covers";

let native: NativeShell;
const cleanups: Array<() => void | Promise<void>> = [];

beforeEach(() => {
  native = installNativeShell()
    .answer("library_choose_cover_resource", { events: [] })
    // A changed library has the app read the reading time again (state/ui), once that module is loaded.
    .answer("reading_time_load", { totals: [], daily: [], hourly: [], open: [] });
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  native.restore();
});

async function ownerWithImage() {
  const owner = new ResourceOwner(
    {
      ...resourceAdapter,
      pick: async () => [{ id: "native-image", name: "cover.jpg", mimeType: "image/jpeg", size: 4 }],
      release: async () => {},
    },
    () => {},
  );
  cleanups.push(() => owner.dispose());
  const ref = (await owner.pick()).resources[0]!;
  return { owner, ref };
}

test("an actor's own image resource becomes the cover through the native id, and the library hears of it", async () => {
  const { owner, ref } = await ownerWithImage();
  const changed: string[] = [];
  cleanups.push(onAppEvent("book-changed", ({ bookId }) => changed.push(bookId)));
  await chooseBookCoverResource(owner, "b1", ref.id, "plugin:calibre-import");
  expect(native.callsTo("library_choose_cover_resource")).toEqual([
    // The plugin's public reference never reaches the native side, only the host's own id.
    { bookId: "b1", resourceId: "native-image", origin: "plugin:calibre-import" },
  ]);
  expect(changed).toEqual(["b1"]);
  // The resource stays the actor's to release.
  expect((await owner.stat(ref.id)).state).toBe("ready");
});

test("a resource the actor does not own is refused before anything is written", async () => {
  const { owner } = await ownerWithImage();
  await expect(chooseBookCoverResource(owner, "b1", "someone-elses", "plugin:calibre-import")).rejects.toMatchObject({
    code: "fs/not-found",
  });
  expect(native.callsTo("library_choose_cover_resource")).toEqual([]);
});

test("the native refusal of a non-image reaches the caller as library/invalid-cover", async () => {
  const { owner, ref } = await ownerWithImage();
  native.fail("library_choose_cover_resource", "library/invalid-cover", "The picked file is not an image");
  await expect(chooseBookCoverResource(owner, "b1", ref.id, "plugin:calibre-import")).rejects.toMatchObject({
    code: "library/invalid-cover",
  });
});
