/**
 * The picture viewer over a reading session: what it shows is what
 * `readerImage` reports, and a picture never outlives the reading it was
 * opened from.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { act } from "react";
import type { ReadingLocation } from "@read-aware/core";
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
const pictures = () => app.screen.queryAllByRole("dialog").map((dialog) => dialog.getAttribute("aria-label"));
const drawn = () => app.screen.getByRole("img").style.transform;

test("the reader zooms, turns, resets and closes the open picture, and that is what is reported", async () => {
  await app.render(<Reader />);
  let session!: ReturnType<typeof startReading>;
  await act(async () => void (session = startReading()));
  expect(readerImage.snapshot()).toBeNull();
  await openPicture("The road", session);
  expect(readerImage.snapshot()).toMatchObject({ ...session, scale: 1, rotation: 0, panX: 0, panY: 0 });
  const press = (name: string) => app.user.click(app.screen.getByRole("button", { name }));

  await press("Zoom in");
  expect(drawn()).toContain("scale(1.5)");
  expect(readerImage.snapshot()).toMatchObject({ scale: 1.5 });
  await press("Zoom out");
  expect(drawn()).toContain("scale(1)");
  await press("Rotate");
  await press("Zoom in");
  expect(drawn()).toContain("rotate(90deg)");
  expect(readerImage.snapshot()).toMatchObject({ scale: 1.5, rotation: 90 });
  await app.user.keyboard("0");
  expect(drawn()).toBe("translate(0px, 0px) rotate(0deg) scale(1)");
  await app.user.keyboard("{Escape}");
  expect(pictures()).toEqual([]);
  expect(readerImage.snapshot()).toBeNull();
});

test("a second picture takes the first one's place", async () => {
  await app.render(<Reader />);
  let session!: ReturnType<typeof startReading>;
  await act(async () => void (session = startReading()));
  await openPicture("The road", session);
  const first = readerImage.snapshot()!.id;
  await openPicture("The river", session);
  expect(pictures()).toEqual(["The river"]);
  expect(readerImage.snapshot()!.id).not.toBe(first);
  // What the first one still says of itself no longer closes anything.
  await act(async () => viewer.closeLightbox("user", first));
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
