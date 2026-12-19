/** The parts of a key press the chat composer decides on. */
export type ComposerKeyPress = {
  key: string;
  shiftKey: boolean;
  /** 229 while an IME holds the key (WebKit's decisive signal). */
  keyCode: number;
  /** The native event's own composition flag (Chrome, Firefox). */
  isComposing: boolean;
};

/**
 * Whether a key press in the chat composer sends the message. Enter sends;
 * Shift+Enter inserts a newline. The Enter that confirms an IME candidate never
 * sends: keyCode 229 is the decisive signal on WebKit (where compositionend can
 * fire before this keydown), isComposing covers Chrome and Firefox, and
 * `composing` (tracked from compositionstart to compositionend) is a redundant
 * guard.
 */
export function composerKeySends(press: ComposerKeyPress, composing: boolean): boolean {
  if (press.key !== "Enter" || press.shiftKey) return false;
  return !(composing || press.isComposing || press.keyCode === 229);
}
