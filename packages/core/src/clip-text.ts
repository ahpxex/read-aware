/**
 * The start of a text, at most `max` UTF-16 units long and never half a
 * character. A plain `slice` can end between the two units of an emoji or a
 * rare Chinese character; what is left of it is no character at all, which the
 * native side refuses and a screen shows as a box.
 */
export function clipText(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}
