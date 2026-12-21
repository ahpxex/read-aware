import type { UserFontEntry } from "@/domain/fonts";
import type { UserFontDownload } from "../hooks/useUserFontDownloads";

/** The settings copy naming a pending font's download state. */
export const FONT_DOWNLOAD_LABEL = {
  syncing: "font.syncing",
  "sign-in": "font.signInToDownload",
  locked: "font.locked",
} as const satisfies Record<Exclude<UserFontDownload, "here">, string>;

/**
 * "TTF · 1.4 MB" — the file facts under an imported font's parsed name,
 * followed by `pending` (the download state, worded) while its bytes are not here.
 */
export function fontMeta(font: UserFontEntry, pending: string | null): string {
  const size =
    font.byteSize >= 1024 * 1024
      ? `${(font.byteSize / (1024 * 1024)).toFixed(1)} MB`
      : `${Math.max(1, Math.round(font.byteSize / 1024))} KB`;
  const base = `${font.format.toUpperCase()} · ${size}`;
  return pending === null ? base : `${base} · ${pending}`;
}
