import { useAtomValue } from "jotai";
import { pluginMenuId } from "@/features/menus";
import {
  actionEnabled,
  actionVisible,
  contributionText,
  renderPluginIcon,
  selectionActionOver,
  selectionActionsAtom,
  type SelectionActionInput,
} from "@/features/plugins";
import type { BarAction } from "../lib/bar-action";
import type { SystemTextHandlers } from "../lib/system-text-handlers";
import { useSystemTextMenuItems } from "./useSystemTextMenuItems";

/**
 * What others bring to the bars over words: the operating system's text
 * services and the plugins' selection actions. `lookupIds` are the plugin
 * actions that show in the bar until the user arranges them otherwise.
 */
export function useContributedActions(
  pluginInput: SelectionActionInput | null,
  systemText: SystemTextHandlers | null,
): { system: BarAction[]; plugin: BarAction[]; lookupIds: string[] } {
  const registered = useAtomValue(selectionActionsAtom);
  const system = useSystemTextMenuItems(systemText);
  if (!pluginInput) return { system, plugin: [], lookupIds: [] };
  const actions = registered.filter(actionVisible);
  return {
    system,
    plugin: actions.map((action) => {
      const { title, icon, run } = selectionActionOver(action, pluginInput);
      return {
        id: pluginMenuId(action.key),
        label: contributionText(title),
        disabled: !actionEnabled(action),
        checked: action.state?.checked,
        renderIcon: (size) => renderPluginIcon(icon, size),
        run,
      };
    }),
    lookupIds: actions.filter((action) => action.role === "lookup").map((action) => pluginMenuId(action.key)),
  };
}
