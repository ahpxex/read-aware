import { textExtent } from "@read-aware/core";
import type { RegisteredSelectionAction, SelectionActionInput } from "./plugin-types";
import { runPluginContribution } from "./run-result";

/**
 * A plugin's selection action over the words of `input`: its name and icon
 * there, and running it. An action that does something else with a sentence
 * than with a word (look up, translate) is named for what it is about to do,
 * and is told by the same rule which of the two it was given. `glance` is what
 * it says of them without being chosen, where it offers that.
 */
export function selectionActionOver(action: RegisteredSelectionAction, input: SelectionActionInput) {
  const extent = textExtent(input.text);
  const { glance } = action;
  const named = extent === "passage" && action.passage ? action.passage : action;
  return {
    title: named.title,
    icon: named.icon ?? action.icon,
    run: (): void =>
      void runPluginContribution(action.pluginId, action.pluginName, () => action.run({ ...input, extent }), {
        presentation: action.presentation,
        owner: action.run,
        // "Dictionary" would be the wrong name over a translation.
        title: named === action ? undefined : named.title,
      }),
    glance: glance && (() => glance({ ...input, extent })),
  };
}
