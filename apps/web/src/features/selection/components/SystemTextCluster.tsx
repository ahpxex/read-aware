/**
 * The operating system's text services inside the mark menu, which has
 * no general overflow of its own: the items the user keeps visible in the
 * selection menu render inline, the rest behind one quiet trigger — the same
 * arrangement as PluginSelectionCluster beside it. Renders nothing when the
 * host offers no text service.
 */
import { DotsThreeVertical } from "@phosphor-icons/react";
import { useAtomValue } from "jotai";
import { DropdownMenu, IconButton, Tooltip } from "@read-aware/ui";
import { useTranslation } from "@/i18n";
import { CORE_OVERFLOW_DEFAULTS, menuConfigAtom, resolveSurfaceLayout } from "@/features/menus";
import { useSystemTextMenuItems, type SystemTextMenuItem } from "../hooks/useSystemTextMenuItems";
import type { SystemTextHandlers } from "../lib/system-text-handlers";

/** Matches the quiet ghost-button styling of the hosting menus. */
const actionButtonClass = "rounded-control text-fg-muted hover:bg-fg/5 hover:text-fg focus-visible:ring-fg";

export function SystemTextCluster({
  handlers,
  divider,
  overflowSide = "bottom",
}: {
  /** The passage's text services, or null when the menu has no target. */
  handlers: SystemTextHandlers | null;
  /** Rendered before the cluster when at least one item exists. */
  divider?: React.ReactNode;
  overflowSide?: "top" | "bottom";
}) {
  const { t } = useTranslation("reader");
  const items = useSystemTextMenuItems(handlers);
  const menuConfig = useAtomValue(menuConfigAtom);
  if (items.length === 0) return null;

  const byId = new Map(items.map((item) => [item.id, item] as const));
  const layout = resolveSurfaceLayout(menuConfig.selection, [...byId.keys()], {
    defaultOverflowIds: CORE_OVERFLOW_DEFAULTS.selection,
  });
  const pick = (ids: string[]) =>
    ids.map((id) => byId.get(id)).filter((item): item is SystemTextMenuItem => item !== undefined);
  const inline = pick(layout.visible);
  const overflow = pick(layout.overflow);

  return (
    <>
      {divider}
      {inline.map((item) => (
        <Tooltip key={item.id} content={item.label} side="top">
          <IconButton
            label={item.label}
            size="sm"
            onClick={item.run}
            className={actionButtonClass}
            icon={item.renderIcon(14)}
          />
        </Tooltip>
      ))}
      {overflow.length > 0 && (
        <DropdownMenu
          align="right"
          side={overflowSide}
          triggerLabel={t("textServices.more")}
          trigger={
            <span className={`flex h-7 w-7 items-center justify-center ${actionButtonClass}`}>
              <DotsThreeVertical size={14} weight="bold" aria-hidden="true" />
            </span>
          }
          items={overflow.map((item) => ({ label: item.label, icon: item.renderIcon(15), onClick: item.run }))}
        />
      )}
    </>
  );
}
