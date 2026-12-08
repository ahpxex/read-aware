import { AppWindow } from "@phosphor-icons/react";
import type { TextApp } from "../platform/text-services";

/**
 * An Android text-processing app's own launcher icon (platform/text-services),
 * or a generic app glyph when the system could not render it. Shared by the
 * reader's menus and the Menus settings editor, which name the app alike.
 */
export function TextAppIcon({ app, size }: { app: TextApp; size: number }) {
  if (!app.icon) return <AppWindow size={size} weight="regular" aria-hidden="true" />;
  return <img src={app.icon} width={size} height={size} alt="" aria-hidden="true" className="rounded-fine" />;
}
