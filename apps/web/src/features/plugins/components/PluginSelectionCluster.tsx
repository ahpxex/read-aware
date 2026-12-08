/**
 * Plugin-contributed actions inside the reader's selection/annotation menus.
 * Placement is user-owned (docs/plugins/plugin-system.md §7): promoted actions render
 * inline, everything else lives behind one quiet overflow trigger.
 * Renders nothing when no plugin contributes — the menus stay untouched.
 * A lookup-role action opens the remembered lookup source, and the overflow
 * offers the other one (lib/lookup-source).
 */
import { PuzzlePiece } from "@phosphor-icons/react";
import { useAtomValue } from "jotai";
import { DropdownMenu, IconButton, Tooltip } from "@read-aware/ui";
import { useTranslation } from "../../../i18n";
import { menuConfigAtom, pluginMenuId, resolveSurfaceLayout } from "../../menus/state/menu-config";
import { renderPluginIcon } from "../lib/plugin-icons";
import { useLookupAlternate } from "../hooks/useLookupAlternate";
import { runSelectionAction } from "../lib/lookup-source";
import type { RegisteredSelectionAction, SelectionActionInput } from "../lib/plugin-types";
import { selectionActionsAtom } from "../state/plugin-store";
import { contributionText } from "../../../i18n/plugin-text";
import { actionEnabled, actionVisible } from "../lib/plugin-action-state";

/** Matches the quiet ghost-button styling of the hosting menus. */
const actionButtonClass = "rounded-control text-fg-muted hover:bg-fg/5 hover:text-fg focus-visible:ring-fg";

type PluginSelectionClusterProps = {
  /** The current selection context, or null when the menu has no target. */
  input: SelectionActionInput | null;
  /** Rendered before the cluster when at least one action exists. */
  divider?: React.ReactNode;
  /** Direction for the overflow menu; bottom-anchored toolbars open upward. */
  overflowSide?: "top" | "bottom";
  /** The system dictionary for this passage, where the host has one: the
   *  Look up entry's other source. */
  systemLookUp?: (() => void) | null;
};

export function PluginSelectionCluster({
  input,
  divider,
  overflowSide = "bottom",
  systemLookUp = null,
}: PluginSelectionClusterProps) {
  const { t } = useTranslation("plugins");
  const actions = useAtomValue(selectionActionsAtom).filter(actionVisible);
  const menuConfig = useAtomValue(menuConfigAtom);
  const lookupAlternate = useLookupAlternate(input, systemLookUp);

  if (actions.length === 0 || !input) return null;

  const actionById = new Map(actions.map((action) => [pluginMenuId(action.key), action]));
  const layout = resolveSurfaceLayout(menuConfig.selection, [...actionById.keys()], {
    defaultVisibleIds: actions.filter((action) => action.role === "lookup").map((action) => pluginMenuId(action.key)),
  });
  const inline = layout.visible
    .map((id) => actionById.get(id))
    .filter((action): action is RegisteredSelectionAction => action !== undefined);
  const overflow = layout.overflow
    .map((id) => actionById.get(id))
    .filter((action): action is RegisteredSelectionAction => action !== undefined);

  const run = (action: RegisteredSelectionAction) => runSelectionAction(action, input, systemLookUp);

  return (
    <>
      {divider}
      {inline.map((action) => (
        <Tooltip key={action.key} content={contributionText(action.title)} side="top">
          <IconButton
            label={contributionText(action.title)}
            disabled={!actionEnabled(action)}
            aria-pressed={action.state?.checked}
            size="sm"
            onClick={() => run(action)}
            className={actionButtonClass}
            icon={renderPluginIcon(action.icon, 14)}
          />
        </Tooltip>
      ))}
      {(overflow.length > 0 || lookupAlternate) && (
        <DropdownMenu
          align="right"
          side={overflowSide}
          triggerLabel={t("menu.actions")}
          trigger={
            <span className={`flex h-7 w-7 items-center justify-center ${actionButtonClass}`}>
              <PuzzlePiece size={14} weight="regular" aria-hidden="true" />
            </span>
          }
          items={[
            ...overflow.map((action) => ({
              disabled: !actionEnabled(action),
              checked: action.state?.checked,
              label: contributionText(action.title),
              icon: renderPluginIcon(action.icon, 15),
              onClick: () => run(action),
            })),
            ...(lookupAlternate
              ? [
                  {
                    label: lookupAlternate.label,
                    icon: lookupAlternate.renderIcon(15),
                    onClick: lookupAlternate.run,
                  },
                ]
              : []),
          ]}
        />
      )}
    </>
  );
}
