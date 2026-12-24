/**
 * An image attached to a chat as the desktop app shows it: the attachment,
 * `useWebImage` and the device's image cache read (`web_image_cache_get`),
 * with only the native side answered.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import type { ChatImageAttachment as Attachment } from "../lib/chat-types";
import { ChatImageAttachment } from "./ChatImageAttachment";

let app: AppDom;
beforeEach(async () => {
  app = await installAppDom();
  // jsdom keeps no object URLs: a blob's preview is named, never fetched.
  app.window.URL.createObjectURL = () => "blob:preview";
  app.window.URL.revokeObjectURL = () => {};
});
afterEach(() => app.cleanup());

const attachment: Attachment = { kind: "image", cacheKey: "a".repeat(64), name: "Diagram of a sietch" };

/** The cache's wire format: a format byte (1 = PNG), then the image's bytes. */
const cached = () => new Uint8Array([1, 0x89, 0x50, 0x4e, 0x47]).buffer;

test("an attached image the store could not read in passing says why and shows it once read again", async () => {
  app.native.fail("web_image_cache_get", "db/locked", "database is locked");
  await app.render(<ChatImageAttachment attachment={attachment} />);

  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toContain("ReadAware is busy with your library. Try again in a moment.");
  expect(alert.textContent).not.toContain("no longer on this device");
  expect(alert.textContent).not.toContain("database is locked");

  app.native.answer("web_image_cache_get", cached);
  await app.user.click(app.screen.getByRole("button", { name: "Try again" }));

  expect(await app.screen.findByRole("img", { name: "Diagram of a sietch" })).toBeDefined();
  expect(app.screen.queryByRole("alert")).toBeNull();
});

test("an attached image the device no longer holds says so, with nothing to try again", async () => {
  // An empty answer is a miss: the image expired from this device's cache.
  app.native.answer("web_image_cache_get", () => new Uint8Array([]).buffer);
  await app.render(<ChatImageAttachment attachment={attachment} />);

  const alert = await app.screen.findByRole("alert");
  expect(alert.textContent).toBe("This image is no longer on this device.");
  expect(app.screen.queryByRole("button", { name: "Try again" })).toBeNull();
});
