import { useMemo } from "react";
import { useAtom, useAtomValue } from "jotai";
import { ArrowUUpLeft, CheckSquareOffset, Tag } from "@phosphor-icons/react";
import { useTranslation } from "@/i18n";
import type { MenuOverflowAction } from "@/features/menus";
import { offeredAt, offeredBlocksAtom, shelfInsteadAtom } from "@/features/plugins/runtime";
import type { TopNav } from "@/state/ui";
import { useEnterShelfSelection } from "./useShelfSelection";

/**
 * The shelf's fixed commands for the header's dots menu: selecting books for
 * batch actions and managing tags. Shelf-wide management, not header items —
 * they always close that menu's library group and are never user-arranged.
 */
export function useShelfMoreCommands(page: TopNav, onManageTags: () => void): MenuOverflowAction[] {
  const { t } = useTranslation("shelf");
  const enterSelection = useEnterShelfSelection(page);
  // A way back that needs nothing of the page it leads away from.
  const [instead, setInstead] = useAtom(shelfInsteadAtom);
  const replaced = useAtomValue(offeredBlocksAtom).some(
    (block) => page === "shelf" && block.key === instead && offeredAt(block, "shelf:instead"),
  );
  return useMemo(
    () => [
      {
        id: "shelf:selectBooks",
        label: t("manage.selectBooks"),
        icon: <CheckSquareOffset size={16} weight="regular" aria-hidden="true" />,
        run: () => enterSelection(),
      },
      {
        id: "shelf:manageTags",
        label: t("manage.tags"),
        icon: <Tag size={16} weight="regular" aria-hidden="true" />,
        run: onManageTags,
      },
      ...(replaced
        ? [
            {
              id: "shelf:ownPage",
              label: t("manage.ownPage"),
              icon: <ArrowUUpLeft size={16} weight="regular" aria-hidden="true" />,
              run: () => setInstead(null),
            },
          ]
        : []),
    ],
    [t, enterSelection, onManageTags, replaced, setInstead],
  );
}
