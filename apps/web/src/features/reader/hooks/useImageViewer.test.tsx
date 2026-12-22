/**
 * The picture viewer over a reading session, worked by a plugin or the agent
 * through `readerImage`: every action is answered once the reader sees it, and
 * a picture never outlives the reading it was opened from.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import type { ReaderImageAction, ReadingLocation } from "@read-aware/core";
import { readingRuntime } from "@/domain/reading-runtime";
import { readerImage } from "@/services/reader-image";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { ReaderImageLightbox } from "../components/ReaderImageLightbox";
import { useImageViewer } from "./useImageViewer";

const BOOK = "atlas";
const at: ReadingLocation = { bookId: BOOK, contentVersion: "v1", fraction: 0.2 };
const pixel = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";

let app: AppDom;
let viewer: ReturnType<typeof useImageViewer>;
beforeEach(async () => {
  app = await installAppDom();
});
afterEach(async () => {
  try {
    await app.cleanup();
  } finally {
    readingRuntime.closed();
  }
});

/** The viewer as the reader mounts it. */
function Reader() {
  viewer = useImageViewer(BOOK);
  const image = viewer.lightboxImage;
  return image ? (
    <ReaderImageLightbox
      key={image.id}
      viewerId={image.id}
      session={image.session}
      lifetime={image.lifetime}
      src={image.src}
      alt={image.alt}
      onClose={(origin) => viewer.closeLightbox(origin, image.id)}
    />
  ) : null;
}

function startReading() {
  const sessionId = readingRuntime.begin(BOOK);
  readingRuntime.attach(sessionId, { navigate: async () => at, step: async () => at }, at);
  return { bookId: BOOK, sessionId };
}
const openPicture = (alt: string, session: { bookId: string; sessionId: string }) =>
  act(async () => viewer.setLightboxImage({ src: pixel, alt, session }));
/** Asks for `action` on the picture with that id and waits for the answer. */
async function control(id: string, action: ReaderImageAction) {
  let answer!: Promise<PromiseSettledResult<unknown>[]>;
  // The answer waits for the picture to be drawn, which is when act returns.
  await act(async () => void (answer = Promise.allSettled([readerImage.control({ id, ...action })])));
  return (await answer)[0]!;
}
const pictures = () => app.screen.queryAllByRole("dialog").map((dialog) => dialog.getAttribute("aria-label"));
const drawn = () => app.screen.getByRole("img").style.transform;

test("a plugin zooms, turns, moves, resets and closes the open picture", async () => {
  await app.render(<Reader />);
  let session!: ReturnType<typeof startReading>;
  await act(async () => void (session = startReading()));
  expect(readerImage.snapshot()).toBeNull();
  await openPicture("The road", session);
  const opened = readerImage.snapshot()!;
  expect(opened).toMatchObject({ ...session, scale: 1, rotation: 0, panX: 0, panY: 0 });
  const { id } = opened;
  // jsdom lays nothing out: the stage behind the picture gets its size here.
  Object.defineProperties(app.screen.getByRole("img").parentElement!, {
    clientWidth: { value: 800 },
    clientHeight: { value: 600 },
  });

  expect(await control(id, { action: "zoom-in" })).toMatchObject({
    status: "fulfilled",
    value: { status: "updated", snapshot: { id, scale: 1.5 } },
  });
  expect(drawn()).toContain("scale(1.5)");
  // A move is a share of the stage.
  expect(await control(id, { action: "pan", dx: 0.25, dy: -0.1 })).toMatchObject({
    value: { snapshot: { panX: 0.25, panY: -0.1 } },
  });
  expect(drawn()).toContain("translate(200px, -60px)");
  await control(id, { action: "zoom-out" });
  expect(drawn()).toContain("scale(1)");
  await control(id, { action: "rotate" });
  expect(drawn()).toContain("rotate(90deg)");
  await control(id, { action: "reset" });
  expect(drawn()).toBe("translate(0px, 0px) rotate(0deg) scale(1)");
  expect(await control(id, { action: "close" })).toMatchObject({ value: { status: "closed", id } });
  expect(pictures()).toEqual([]);
  expect(readerImage.snapshot()).toBeNull();
});

test("what the reader does by hand is what a plugin reads", async () => {
  await app.render(<Reader />);
  let session!: ReturnType<typeof startReading>;
  await act(async () => void (session = startReading()));
  await openPicture("The road", session);
  await app.user.click(app.screen.getByRole("button", { name: "Rotate" }));
  await app.user.click(app.screen.getByRole("button", { name: "Zoom in" }));
  expect(readerImage.snapshot()).toMatchObject({ scale: 1.5, rotation: 90 });
  await app.user.keyboard("{Escape}");
  expect(readerImage.snapshot()).toBeNull();
});

test("a second picture takes the first one's place, and requests for the first are refused", async () => {
  await app.render(<Reader />);
  let session!: ReturnType<typeof startReading>;
  await act(async () => void (session = startReading()));
  await openPicture("The road", session);
  const first = readerImage.snapshot()!.id;
  await openPicture("The river", session);
  expect(pictures()).toEqual(["The river"]);
  expect(await control(first, { action: "close" })).toMatchObject({
    status: "rejected",
    reason: { code: "reader/superseded" },
  });
  expect(pictures()).toEqual(["The river"]);
});

test("a picture closes with the reading it was opened from, and one from that reading no longer opens", async () => {
  await app.render(<Reader />);
  let session!: ReturnType<typeof startReading>;
  await act(async () => void (session = startReading()));
  await openPicture("The road", session);
  await act(async () => void startReading());
  expect(pictures()).toEqual([]);
  expect(() => viewer.setLightboxImage({ src: pixel, alt: "The road", session })).toThrow(
    expect.objectContaining({ code: "reader/superseded" }),
  );
});
