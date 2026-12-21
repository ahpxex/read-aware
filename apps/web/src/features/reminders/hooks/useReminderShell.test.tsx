/**
 * Following a tapped notification as the desktop app runs it: the shell's
 * parked tap (`reminders_take_opened`, the `reminder-opened` event) and a
 * ringing Android alarm's app link (the deep-link plugin), with only the
 * native side answered. Where the app goes is what the hook asks of it: a
 * book opened, a top-level surface, or a settings page.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { getDefaultStore } from "jotai";
import type { LibraryBook } from "@/features/library";
import { settingsOpenAtom, settingsSectionRequestAtom, type TopNav } from "@/state/ui";
import { installAppDom, type AppDom } from "@tests/helpers/app-dom";
import { eventually } from "@tests/helpers/eventually";
import type { OpenedNotification } from "@/platform/reminder-delivery";
import { useReminderShell } from "./useReminderShell";

const dune = { id: "book-dune", title: "Dune" } as LibraryBook;

let app: AppDom;
let parked: OpenedNotification | null;
let opened: string[];
let surfaces: TopNav[];

beforeEach(async () => {
  app = await installAppDom();
  parked = null;
  opened = [];
  surfaces = [];
  app.native.answer("reminders_take_opened", () => {
    const tap = parked;
    parked = null;
    return tap;
  });
  app.native.answer("plugin:deep-link|get_current", null);
  app.native.answer("set_kv", null);
  getDefaultStore().set(settingsOpenAtom, false);
  getDefaultStore().set(settingsSectionRequestAtom, null);
});
afterEach(() => app.cleanup());

function Shell({ ready = true }: { ready?: boolean }) {
  useReminderShell({
    ready,
    books: [dune],
    openBook: (book) => opened.push(book.id),
    openSurface: (surface) => surfaces.push(surface),
  });
  return null;
}

/** The reader taps one of the app's notifications while it runs. */
async function tap(notification: OpenedNotification) {
  parked = notification;
  await app.emit("reminder-opened", notification);
}

test("a tapped reminder for a book on the shelf opens the book", async () => {
  await app.render(<Shell />);
  await tap({ reminderId: "r1", bookId: "book-dune", missed: false });

  await eventually(() => expect(opened).toEqual(["book-dune"]));
});

test("a tap that launched the app is followed once the shelf is read", async () => {
  parked = { reminderId: "r1", bookId: "book-dune", missed: false };
  await app.render(<Shell ready={false} />);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(opened).toEqual([]);

  await app.render(<Shell ready />);

  await eventually(() => expect(opened).toEqual(["book-dune"]));
});

test("a tapped reminder whose book left the shelf opens the reminders page", async () => {
  await app.render(<Shell />);
  await tap({ reminderId: "r1", bookId: "book-gone", missed: false });

  await eventually(() => expect(getDefaultStore().get(settingsOpenAtom)).toBe(true));
  expect(getDefaultStore().get(settingsSectionRequestAtom)).toBe("reminders");
  expect(opened).toEqual([]);
});

test("a plugin's notification opens that plugin's page", async () => {
  await app.render(<Shell />);
  await tap({ pluginId: "rss-reader", missed: false });

  await eventually(() => expect(getDefaultStore().get(settingsSectionRequestAtom)).toBe("plugin:rss-reader"));
});

test("a reading notification for a book since removed leaves the shelf to choose from", async () => {
  await app.render(<Shell />);
  await tap({ reading: "book", bookId: "book-gone", missed: false });

  await eventually(() => expect(surfaces).toEqual(["shelf"]));
  expect(getDefaultStore().get(settingsOpenAtom)).toBe(false);
});

test("a ringing alarm's app link opens its book", async () => {
  await app.render(<Shell />);
  await eventually(() => expect(app.native.callsTo("plugin:deep-link|get_current")).toHaveLength(1));

  await app.emit("deep-link://new-url", ["readaware://reminder/r1?book=book-dune"]);

  await eventually(() => expect(opened).toEqual(["book-dune"]));
});
