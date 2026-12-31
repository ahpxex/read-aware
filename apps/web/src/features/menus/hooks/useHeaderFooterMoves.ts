import { useState } from "react";
import { useAtom } from "jotai";
import { useTranslation } from "@/i18n";
import type { HeaderFooterItem, HeaderFooterSettings } from "@/domain/settings/header-footer-settings";
import { headerFooterSettingsAtom } from "@/state/ui";
import {
  headerFooterItemMoves,
  headerFooterPlacement,
  type HeaderFooterMove,
  type HeaderFooterZone,
} from "../lib/header-footer-arrangement";
import type { HeaderFooterItems } from "./useHeaderFooterItems";
import type { MenuItemMoveAction } from "./useMenuItemMoves";
import { useMovedItemFocus } from "./useMovedItemFocus";

/**
 * The keyboard and screen reader path of the header/footer editor: each
 * chip's menu of moves (`headerFooterItemMoves`) and its hide/show button,
 * written through the settings atom as a drag is, with focus kept on the
 * chip that moved and its new place announced.
 *
 * `available` is what the editor offers on this platform (Battery only on a
 * phone); positions are counted among those items, as the editor shows them.
 */
export function useHeaderFooterMoves({ available, nameOf }: Pick<HeaderFooterItems, "available" | "nameOf">) {
  const { t } = useTranslation("settings");
  const [settings, setSettings] = useAtom(headerFooterSettingsAtom);
  const [pending, setPending] = useState<HeaderFooterItem | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const triggerRef = useMovedItemFocus(pending, () => setPending(null));

  const zoneName = (zone: HeaderFooterZone) =>
    zone === "hidden" ? t("menus.headerFooter.notShown") : t(`menus.headerFooter.positions.${zone}`);

  /** Put `item` where `next` has it — a move, a hide or a show the chip asked for. */
  function arrange(item: HeaderFooterItem, next: HeaderFooterSettings) {
    setSettings(next);
    setPending(item);
    const placement = headerFooterPlacement(next, item, available);
    if (!placement) return;
    setAnnouncement(
      t("menus.move.moved", {
        item: nameOf(item),
        zone: zoneName(placement.zone),
        position: placement.position,
        total: placement.count,
      }),
    );
  }

  // A position is a strip running left to right.
  const moveLabel = (move: HeaderFooterMove) => {
    if (move.kind === "earlier") return t("menus.move.left");
    if (move.kind === "later") return t("menus.move.right");
    return t("menus.move.toPosition", { position: zoneName(move.target) });
  };

  const moveActions = (item: HeaderFooterItem): MenuItemMoveAction[] =>
    headerFooterItemMoves(settings, item, available).map((move) => ({
      label: moveLabel(move),
      disabled: false,
      onClick: () => arrange(item, move.next),
    }));

  return { moveActions, arrange, triggerRef, announcement };
}
