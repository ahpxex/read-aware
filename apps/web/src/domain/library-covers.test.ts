import { afterEach, beforeEach, expect, test } from "bun:test";
import { ResourceOwner } from "../services/resource-owner";
import { resourceAdapter } from "../services/resources";
import { onAppEvent } from "../platform/app-events";
import { chooseBookCoverResource } from "./library-covers";

type Call = { command: string; args: Record<string, unknown> };
let calls: Call[] = [];
let answer: () => unknown = () => ({ events: [] });
const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
const cleanups: Array<() => void | Promise<void>> = [];

beforeEach(() => {
  calls = [];
  answer = () => ({ events: [] });
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      __TAURI_INTERNALS__: {
        invoke: async (command: string, args: Record<string, unknown>) => {
          calls.push({ command, args });
          if (command === "library_choose_cover_resource") return answer();
          return undefined;
        },
      },
    },
  });
});

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  if (previous) Object.defineProperty(globalThis, "window", previous);
  else Reflect.deleteProperty(globalThis, "window");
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
  let changed = 0;
  cleanups.push(onAppEvent("library-changed", () => changed++));
  await chooseBookCoverResource(owner, "b1", ref.id, "plugin:calibre-import");
  const native = calls.filter((call) => call.command === "library_choose_cover_resource");
  expect(native).toEqual([
    {
      command: "library_choose_cover_resource",
      // The plugin's public reference never reaches the native side, only the host's own id.
      args: { bookId: "b1", resourceId: "native-image", origin: "plugin:calibre-import" },
    },
  ]);
  expect(changed).toBe(1);
  // The resource stays the actor's to release.
  expect((await owner.stat(ref.id)).state).toBe("ready");
});

test("a resource the actor does not own is refused before anything is written", async () => {
  const { owner } = await ownerWithImage();
  await expect(chooseBookCoverResource(owner, "b1", "someone-elses", "plugin:calibre-import")).rejects.toMatchObject({
    code: "fs/not-found",
  });
  expect(calls.some((call) => call.command === "library_choose_cover_resource")).toBe(false);
});

test("the native refusal of a non-image reaches the caller as library/invalid-cover", async () => {
  const { owner, ref } = await ownerWithImage();
  answer = () => {
    throw { code: "library/invalid-cover", message: "The picked file is not an image" };
  };
  await expect(chooseBookCoverResource(owner, "b1", ref.id, "plugin:calibre-import")).rejects.toMatchObject({
    code: "library/invalid-cover",
  });
});
