/**
 * The recovery kit as a file: plain text in the app's language, so it opens
 * anywhere, prints on one page, and still reads in ten years. It holds the
 * account it opens, the recovery key, the day it was saved and what to do
 * with it — nothing that needs ReadAware to read.
 *
 * Pure: the caller supplies the translated lines and the formatted date.
 */

export type RecoveryKitCopy = {
  title: string;
  /** "Account: …", "Recovery key: …", "Saved on: …" — whole lines, so each
   *  language places its own colon and word order. */
  accountLine: (account: string) => string;
  keyLine: (recoveryKey: string) => string;
  dateLine: (date: string) => string;
  /** Paragraphs after the facts: how to use it, how to keep it. */
  instructions: readonly string[];
};

export type RecoveryKitFacts = {
  /** The account's email or the sync server's name; omitted when not known. */
  account: string | null;
  recoveryKey: string;
  /** Already formatted for the app's language. */
  date: string;
};

export function recoveryKitText(copy: RecoveryKitCopy, facts: RecoveryKitFacts): string {
  const lines = [copy.title, ""];
  if (facts.account) lines.push(copy.accountLine(facts.account));
  lines.push(copy.keyLine(facts.recoveryKey), copy.dateLine(facts.date));
  for (const paragraph of copy.instructions) lines.push("", paragraph);
  return `${lines.join("\n")}\n`;
}

/** `readaware-recovery-kit-2026-12-20.txt`, in local time like the date inside. */
export function recoveryKitFilename(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `readaware-recovery-kit-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.txt`;
}
