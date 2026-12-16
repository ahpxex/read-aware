import { describe, expect, test } from "bun:test";
import { MIN_READING_COLUMN_PX, NO_DOCK_RESERVATION, reserveReaderDocks } from "./reader-dock-layout";

const sizes = { toc: 288, chat: 352 };
const pinned = { left: true, right: true };
const both = { exclusive: false, leftOpen: true, rightOpen: true, pins: pinned, sizes };

describe("reserveReaderDocks", () => {
  test("unpinned docks float over the page however wide the window", () => {
    expect(reserveReaderDocks({ ...both, pins: { left: false, right: false }, workspaceWidth: 4000 })).toEqual(
      NO_DOCK_RESERVATION,
    );
  });

  test("each side's pin is its own: one pinned dock takes room, the other floats", () => {
    expect(reserveReaderDocks({ ...both, pins: { left: false, right: true }, workspaceWidth: 1600 })).toEqual({
      left: 0,
      right: 352,
    });
    expect(reserveReaderDocks({ ...both, pins: { left: true, right: false }, workspaceWidth: 1600 })).toEqual({
      left: 288,
      right: 0,
    });
    // A pin on a closed side reserves nothing.
    expect(
      reserveReaderDocks({ ...both, leftOpen: false, pins: { left: true, right: false }, workspaceWidth: 1600 }),
    ).toEqual(NO_DOCK_RESERVATION);
  });

  test("an unpinned dock leaves the pinned one the whole margin above the minimum column", () => {
    // Both pinned would not fit, but the floating contents dock takes nothing.
    const width = 352 + MIN_READING_COLUMN_PX;
    expect(reserveReaderDocks({ ...both, pins: { left: false, right: true }, workspaceWidth: width })).toEqual({
      left: 0,
      right: 352,
    });
    expect(reserveReaderDocks({ ...both, pins: { left: false, right: true }, workspaceWidth: width - 1 })).toEqual(
      NO_DOCK_RESERVATION,
    );
  });

  test("open pinned docks take their committed widths from the page", () => {
    expect(reserveReaderDocks({ ...both, workspaceWidth: 1600 })).toEqual({ left: 288, right: 352 });
    expect(reserveReaderDocks({ ...both, leftOpen: false, workspaceWidth: 1600 })).toEqual({ left: 0, right: 352 });
    expect(reserveReaderDocks({ ...both, rightOpen: false, workspaceWidth: 1600 })).toEqual({ left: 288, right: 0 });
  });

  test("closed docks, the phone layout and an unmeasured workspace reserve nothing", () => {
    expect(reserveReaderDocks({ ...both, leftOpen: false, rightOpen: false, workspaceWidth: 1600 })).toEqual(
      NO_DOCK_RESERVATION,
    );
    expect(reserveReaderDocks({ ...both, exclusive: true, workspaceWidth: 1600 })).toEqual(NO_DOCK_RESERVATION);
    expect(reserveReaderDocks({ ...both, workspaceWidth: 0 })).toEqual(NO_DOCK_RESERVATION);
    expect(reserveReaderDocks({ ...both, workspaceWidth: Number.NaN })).toEqual(NO_DOCK_RESERVATION);
  });

  test("the page keeps its minimum column, exactly at the boundary and not one pixel under", () => {
    const fits = 288 + 352 + MIN_READING_COLUMN_PX;
    expect(reserveReaderDocks({ ...both, workspaceWidth: fits })).toEqual({ left: 288, right: 352 });
    // One pixel short: the left dock yields first and floats over the page.
    expect(reserveReaderDocks({ ...both, workspaceWidth: fits - 1 })).toEqual({ left: 0, right: 352 });
  });

  test("the chat yields next, and the left dock keeps room when only it fits", () => {
    const wideChat = { toc: 240, chat: 640 };
    // Chat alone would leave 360 - 1; the narrower contents dock alone still fits.
    expect(reserveReaderDocks({ ...both, sizes: wideChat, workspaceWidth: 640 + MIN_READING_COLUMN_PX - 1 })).toEqual({
      left: 240,
      right: 0,
    });
    // Nothing fits: every dock floats.
    expect(reserveReaderDocks({ ...both, sizes: wideChat, workspaceWidth: 240 + MIN_READING_COLUMN_PX - 1 })).toEqual(
      NO_DOCK_RESERVATION,
    );
    expect(reserveReaderDocks({ ...both, leftOpen: false, workspaceWidth: 352 + MIN_READING_COLUMN_PX - 1 })).toEqual(
      NO_DOCK_RESERVATION,
    );
  });
});
