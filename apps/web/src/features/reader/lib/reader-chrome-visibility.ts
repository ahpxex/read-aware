/**
 * What of the reader's chrome is on screen. The chrome (`visible`) comes and
 * goes with a tap on the page, but parts of it stay without it: a pinned top
 * bar, and a side dock pinned beside the page. A phone instead shows one tall
 * sheet at a time, rising from the bottom edge, and the bars step aside for
 * it; its chat rises as a page of its own, over the bars. Panels that only work while seen (the book search, revealing the current
 * chapter), and the header buttons that show or hide a panel, ask here rather
 * than reading `visible` or whether a panel is open.
 */

export type ReaderChromeInput<View extends string> = {
  isPhone: boolean;
  /** The chrome shows (a tap on the page toggles it). */
  visible: boolean;
  /** The top bar is pinned (desktop only). */
  headerPinned: boolean;
  /** The left dock shows: with the chrome, or pinned beside the page. */
  leftShown: boolean;
  /** The right dock (the chat, or a plugin's panel) shows, likewise; on a phone, with the chrome. */
  rightShown: boolean;
  searchOpen: boolean;
  /** The header's search button sits in "More": the search opens as a dialog. */
  searchDialog: boolean;
  /** The side panel is open, showing `sideView`. */
  sideOpen: boolean;
  sideView: View;
  /** The chat is open. */
  chatOpen: boolean;
  /** A plugin's panel is open, in the chat's place or as a phone's sheet. */
  pluginOpen: boolean;
  appearanceOpen: boolean;
  /** A phone's toolbar sits at the top, so appearance opens as a short sheet. */
  toolbarOnTop: boolean;
};

export type ReaderChrome<View extends string> = {
  /** The phone sheet showing, if any. */
  phoneSheet: View | "search" | "plugin" | "appearance" | null;
  /** The chrome's bars show (a phone's step aside for a tall sheet). */
  barsVisible: boolean;
  topBarShown: boolean;
  /** The book search is on screen: in the top bar's popup, a dialog or a sheet. */
  searchShown: boolean;
  /** `view` is on screen in the side dock or a phone sheet. */
  sideShown: (view: View) => boolean;
  /** The chat is on screen. */
  chatShown: boolean;
  /** The chat is on screen as a phone's page, which covers the bars: they stay
   *  where they are under it, out of reach. */
  chatPageShown: boolean;
  /** The plugin's panel is on screen. */
  pluginShown: boolean;
};

export function readerChrome<View extends string>(input: ReaderChromeInput<View>): ReaderChrome<View> {
  const phoneSheet: ReaderChrome<View>["phoneSheet"] = !input.isPhone
    ? null
    : input.searchOpen
      ? "search"
      : input.sideOpen
        ? input.sideView
        : input.pluginOpen
          ? "plugin"
          : input.toolbarOnTop && input.appearanceOpen
            ? "appearance"
            : null;
  const barsVisible = input.visible && (phoneSheet === null || phoneSheet === "appearance");
  // A pinned top bar (never on a phone) stays while the chrome comes and goes.
  const topBarShown = barsVisible || input.headerPinned;
  const chatShown = input.rightShown && input.chatOpen;
  return {
    phoneSheet,
    barsVisible,
    topBarShown,
    // The popup rides the top bar; the dialog and a phone's sheet show while open.
    searchShown: input.searchOpen && (input.isPhone || input.searchDialog || topBarShown),
    sideShown: (view) =>
      input.isPhone ? phoneSheet === view : input.leftShown && input.sideOpen && input.sideView === view,
    chatShown,
    chatPageShown: input.isPhone && chatShown,
    pluginShown: input.isPhone ? phoneSheet === "plugin" : input.rightShown && input.pluginOpen,
  };
}
