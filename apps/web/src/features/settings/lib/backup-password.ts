export type BackupPasswordProblem = "short" | "long";

/** What the native archive policy refuses about a password: Unicode scalar count and UTF-8 bytes. */
export function backupPasswordProblem(password: string): BackupPasswordProblem | null {
  // oxlint-disable-next-line typescript/no-misused-spread -- the native policy counts Unicode scalars, not graphemes
  if ([...password].length < 12) return "short";
  return new TextEncoder().encode(password).length > 1024 ? "long" : null;
}
