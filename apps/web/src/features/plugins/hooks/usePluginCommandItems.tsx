/**
 * Plugin contributions as command-palette items, independent of user menu
 * placement but respecting the current action state: explicit plugin
 * commands plus shelf header popups (opened in the Dialog host). Plugin
 * pages are destinations, listed in the palette's "Go to" section with the
 * built-in pages. Reader-surface actions stay out — they need an open book.
 */
import { useMemo } from "react";
import { useAtomValue } from "jotai";
import { useTranslation } from "../../../i18n";
import type { CommandItem } from "../../command/lib/build-commands";
import { openHeaderActionDialog } from "../lib/open-header-action";
import { renderPluginIcon } from "../lib/plugin-icons";
import { pluginTextIn } from "../../../i18n/plugin-text";
import { runPluginContribution } from "../lib/run-result";
import { headerActionsAtom, pluginCommandsAtom } from "../state/plugin-store";
import { actionEnabled, actionVisible } from "../lib/plugin-action-state";

export function usePluginCommandItems(): CommandItem[] {
  const commands = useAtomValue(pluginCommandsAtom);
  const headerActions = useAtomValue(headerActionsAtom);
  // The palette stays mounted, so titles and plugin names resolve in the
  // language this render sees and rebuild when it changes.
  const { i18n } = useTranslation();
  const language = i18n.language;

  return useMemo(() => {
    const items: CommandItem[] = [];
    for (const command of commands) {
      if (!actionVisible(command)) continue;
      items.push({
        id: `plugin-command-${command.key}`,
        kind: "action",
        group: "plugins",
        title: pluginTextIn(command.title, language),
        subtitle: pluginTextIn(command.pluginName, language),
        keywords: command.keywords,
        disabled: !actionEnabled(command),
        checked: command.state?.checked,
        icon: renderPluginIcon(command.icon, 16),
        perform: () => {
          void runPluginContribution(command.pluginId, command.pluginName, command.run);
        },
      });
    }
    for (const action of headerActions) {
      // Plugin pages are destinations: the palette's "Go to" section lists them.
      if (action.surface !== "shelf" || action.presentation === "page" || !actionVisible(action)) continue;
      items.push({
        id: `plugin-action-${action.key}`,
        kind: "action",
        group: "plugins",
        title: pluginTextIn(action.title, language),
        subtitle: pluginTextIn(action.pluginName, language),
        disabled: !actionEnabled(action),
        checked: action.state?.checked,
        icon: renderPluginIcon(action.icon, 16),
        perform: () => {
          void openHeaderActionDialog(action, {});
        },
      });
    }
    return items;
  }, [commands, headerActions, language]);
}
