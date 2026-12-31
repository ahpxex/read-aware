import { describe, expect, it } from "bun:test";
import { readerChrome, type ReaderChromeInput } from "./reader-chrome-visibility";

const desktop: ReaderChromeInput<"contents" | "notes"> = {
  isPhone: false,
  visible: false,
  headerPinned: false,
  leftShown: false,
  rightShown: false,
  searchOpen: false,
  searchDialog: false,
  sideOpen: false,
  sideView: "contents",
  chatOpen: false,
  pluginOpen: false,
  appearanceOpen: false,
  toolbarOnTop: false,
};

describe("readerChrome", () => {
  it("shows the search popup only while its top bar shows", () => {
    expect(readerChrome({ ...desktop, searchOpen: true }).searchShown).toBe(false);
    expect(readerChrome({ ...desktop, searchOpen: true, visible: true }).searchShown).toBe(true);
  });

  it("keeps the search on screen in a pinned top bar while the chrome is hidden", () => {
    const chrome = readerChrome({ ...desktop, searchOpen: true, headerPinned: true });
    expect(chrome.topBarShown).toBe(true);
    expect(chrome.barsVisible).toBe(false);
    expect(chrome.searchShown).toBe(true);
  });

  it("shows the search dialog whenever it is open", () => {
    expect(readerChrome({ ...desktop, searchOpen: true, searchDialog: true }).searchShown).toBe(true);
    expect(readerChrome({ ...desktop, searchDialog: true }).searchShown).toBe(false);
  });

  it("shows a dock pinned beside the page without the chrome, and only its own view", () => {
    const pinned = readerChrome({ ...desktop, sideOpen: true, leftShown: true });
    expect(pinned.sideShown("contents")).toBe(true);
    expect(pinned.sideShown("notes")).toBe(false);
    expect(readerChrome({ ...desktop, sideOpen: true }).sideShown("contents")).toBe(false);
  });

  it("tells an open chat the hidden chrome keeps off screen from a shown one", () => {
    expect(readerChrome({ ...desktop, chatOpen: true }).chatShown).toBe(false);
    expect(readerChrome({ ...desktop, chatOpen: true, rightShown: true }).chatShown).toBe(true);
    expect(readerChrome({ ...desktop, rightShown: true }).chatShown).toBe(false);
  });

  it("shows a plugin's panel as the chat's dock, and as a phone's sheet", () => {
    expect(readerChrome({ ...desktop, pluginOpen: true }).pluginShown).toBe(false);
    expect(readerChrome({ ...desktop, pluginOpen: true, rightShown: true })).toMatchObject({
      pluginShown: true,
      chatShown: false,
      phoneSheet: null,
    });
    const phone = readerChrome({ ...desktop, isPhone: true, visible: true, rightShown: true, pluginOpen: true });
    expect(phone).toMatchObject({ phoneSheet: "plugin", pluginShown: true, chatPageShown: false, barsVisible: false });
  });

  it("gives a phone one sheet at a time, the search first, and steps the bars aside", () => {
    const phone = { ...desktop, isPhone: true, visible: true };
    const both = readerChrome({ ...phone, searchOpen: true, sideOpen: true, sideView: "notes" });
    expect(both.phoneSheet).toBe("search");
    expect(both.searchShown).toBe(true);
    expect(both.sideShown("notes")).toBe(false);
    expect(both.barsVisible).toBe(false);
    const notes = readerChrome({ ...phone, sideOpen: true, sideView: "notes" });
    expect(notes.sideShown("notes")).toBe(true);
    const appearance = readerChrome({ ...phone, appearanceOpen: true, toolbarOnTop: true });
    expect(appearance.phoneSheet).toBe("appearance");
    expect(appearance.barsVisible).toBe(true);
  });

  it("gives a phone's chat a page over the bars, which stay under it", () => {
    const chat = { ...desktop, visible: true, rightShown: true, chatOpen: true };
    expect(readerChrome({ ...chat, isPhone: true })).toMatchObject({
      chatShown: true,
      chatPageShown: true,
      barsVisible: true,
    });
    expect(readerChrome(chat)).toMatchObject({ chatShown: true, chatPageShown: false });
  });
});
