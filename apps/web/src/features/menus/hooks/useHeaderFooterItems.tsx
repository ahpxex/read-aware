/**
 * What the header and footer strips can hold on this device now, with the name
 * and icon each goes by where they are arranged: the app's own items (Battery
 * only where the device reports one) and what the running plugins have.
 */
import type { ReactNode } from "react";
import { useAtomValue } from "jotai";
import { BatteryHigh, Book, BookOpenText, Clock, Files, Percent, type Icon } from "@phosphor-icons/react";
import { useTranslation } from "@/i18n";
import {
  HEADER_FOOTER_ITEMS,
  isHeaderFooterPluginItem,
  type HeaderFooterCoreItem,
  type HeaderFooterItem,
} from "@/domain/settings/header-footer-settings";
import { contributionText, renderPluginIcon } from "@/features/plugins";
import { readerStatusAtom } from "@/features/plugins/runtime";
import { isMobileOS } from "@/platform/environment";

const CORE_ICONS: Record<HeaderFooterCoreItem, Icon> = {
  chapter: BookOpenText,
  bookTitle: Book,
  progress: Percent,
  pages: Files,
  time: Clock,
  battery: BatteryHigh,
};
const ICON_SIZE = 13;

export type HeaderFooterItems = {
  available: HeaderFooterItem[];
  nameOf(item: HeaderFooterItem): string;
  iconOf(item: HeaderFooterItem): ReactNode;
};

export function useHeaderFooterItems(): HeaderFooterItems {
  const { t } = useTranslation("settings");
  const status = useAtomValue(readerStatusAtom);
  const batteryOffered = isMobileOS();
  const registered = (item: HeaderFooterItem) => status.find(({ key }) => key === item);
  return {
    available: [
      ...HEADER_FOOTER_ITEMS.filter((item) => item !== "battery" || batteryOffered),
      ...status.map(({ key }) => key).filter(isHeaderFooterPluginItem),
    ],
    nameOf(item) {
      if (!isHeaderFooterPluginItem(item)) return t(`menus.headerFooter.items.${item}`);
      const title = registered(item)?.title;
      return title ? contributionText(title) : item;
    },
    iconOf(item) {
      if (isHeaderFooterPluginItem(item)) return renderPluginIcon(registered(item)?.icon, ICON_SIZE);
      const CoreIcon = CORE_ICONS[item];
      return <CoreIcon size={ICON_SIZE} aria-hidden="true" />;
    },
  };
}
