/**
 * The operating system's text services as menu actions (issue #55): Look Up
 * in the system dictionary (macOS, iOS), and on Android each installed app
 * that accepts selected text plus Share.
 *
 * Every surface that offers selection actions (the selection bar, the
 * text-unit menu, the touch hold menu, the mark menu, the chat's) takes its
 * items from here, so they agree on what exists and how it is named; where an
 * item sits is the user's selection-menu arrangement.
 */
import { BookOpenText, ShareNetwork } from "@phosphor-icons/react";
import type { ReactNode } from "react";
import { useTranslation } from "@/i18n";
import { useTextServices } from "@/hooks/useTextServices";
import { TextAppIcon } from "@/components/TextAppIcon";
import { textAppMenuId } from "@/features/menus";
import type { SystemTextHandlers } from "../lib/system-text-handlers";

export type SystemTextMenuItem = {
  /** The selection-menu id (`core:lookUp`, `core:share`, `textapp:…`). */
  id: string;
  label: string;
  renderIcon: (size: number) => ReactNode;
  run: () => void;
};

/** The system text items this host offers, bound to `handlers`; none when the
 *  menu has no passage (null handlers). */
export function useSystemTextMenuItems(handlers: SystemTextHandlers | null): SystemTextMenuItem[] {
  const { t } = useTranslation("reader");
  const services = useTextServices();
  if (!handlers) return [];
  const items: SystemTextMenuItem[] = [];
  if (services.lookUp) {
    items.push({
      id: "core:lookUp",
      label: t("menu.lookUp"),
      renderIcon: (size) => <BookOpenText size={size} weight="regular" aria-hidden="true" />,
      run: handlers.lookUp,
    });
  }
  if (services.share) {
    items.push({
      id: "core:share",
      label: t("menu.share"),
      renderIcon: (size) => <ShareNetwork size={size} weight="regular" aria-hidden="true" />,
      run: handlers.share,
    });
  }
  for (const app of services.apps) {
    items.push({
      id: textAppMenuId(app),
      label: app.label,
      renderIcon: (size) => <TextAppIcon app={app} size={size} />,
      run: () => handlers.openApp(app),
    });
  }
  return items;
}
