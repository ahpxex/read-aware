import { expect, test } from "bun:test";
import { composerKeySends, type ComposerKeyPress } from "./composer-keys";

const enter: ComposerKeyPress = { key: "Enter", shiftKey: false, keyCode: 13, isComposing: false };

test("Enter sends and Shift+Enter does not", () => {
  expect(composerKeySends(enter, false)).toBe(true);
  expect(composerKeySends({ ...enter, shiftKey: true }, false)).toBe(false);
  expect(composerKeySends({ key: "a", shiftKey: false, keyCode: 65, isComposing: false }, false)).toBe(false);
});

test("the Enter that confirms an IME candidate never sends, whichever signal reports it", () => {
  // Chrome and Firefox flag the keydown itself.
  expect(composerKeySends({ ...enter, isComposing: true }, false)).toBe(false);
  // WebKit can end the composition before this keydown, leaving only keyCode 229.
  expect(composerKeySends({ ...enter, keyCode: 229 }, false)).toBe(false);
  // Between compositionstart and compositionend.
  expect(composerKeySends(enter, true)).toBe(false);
});
